#!/usr/bin/env node
import { spawn, spawnSync } from "node:child_process";
import { randomBytes, timingSafeEqual } from "node:crypto";
import { mkdirSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { dirname } from "node:path";
import { StringDecoder } from "node:string_decoder";
import {
    DEFAULT_IDLE_MINUTES,
    STATE_FILE,
    applyEdit,
    assertItemName,
    assertItemSelection,
    assertNewFolderName,
    assertReason,
    buildArbitraryCommand,
    buildFixedCommand,
    buildLoginItem,
    changedItems,
    charDisplayWidth,
    canConnect,
    clientName,
    compareFields,
    compareItems,
    describeUris,
    displaySafe,
    displaySafeOutput,
    findFolderId,
    findItemByName,
    folderChange,
    folderLabel,
    generateArgs,
    idleMinutes,
    isProcessAlive,
    listDetails,
    matchesSearch,
    needsNoteApproval,
    noteContents,
    parseUris,
    partitionMove,
    passwordOf,
    readState,
    selectItems,
    summarizeHealth,
    summarizeFolders,
    summarizeItems,
    uniqueNames,
    usernameValue,
} from "./vault-core.mjs";
import { applySecretChanges, describeSecretChanges, editItem, parseSecretChanges, targetLabel } from "./secret-fields.mjs";
import { approveAndSave, createSecretBuffer, createTypeAheadFilter, saveIfNameUnused, saveIfUnchanged } from "./secret-input.mjs";

const MAX_BODY_BYTES = 64 * 1024;
const COMMAND_TIMEOUT_MS = 2 * 60 * 1000;
const MAX_UNLOCK_ATTEMPTS = 3;
const TYPE_AHEAD_WINDOW_MS = 300;
const PASTE_SETTLE_MS = 150;
const CLOSE_DELAY_MS = 3000;
const IMMEDIATE_ROUTES = new Set(["/status", "/stop"]);
const CANCELLED_MESSAGE = "リクエストが取り消されたか、終了の処理が始まったため、実行しませんでした。";

const token = randomBytes(32).toString("hex");
const shutdownController = new AbortController();
const rememberedApprovals = new Set();
let session = null;
let idleLimitMinutes = DEFAULT_IDLE_MINUTES;
let server = null;
let idleTimer = null;
let shuttingDown = false;
let queue = Promise.resolve();
let activeWork = Promise.resolve();
let workRunning = false;

function say(...lines) {
    process.stdout.write(lines.map((line) => `${displaySafe(line)}\n`).join(""));
}

function section(title) {
    const time = new Date().toLocaleTimeString("ja-JP", { hour12: false });
    say("", "─".repeat(60), `[${time}] ${title}`, "");
}

function sayDetails(rows) {
    say(...rows.map(([label, value]) => `  ${label}: ${value}`));
}

function delay(ms) {
    return new Promise((resolve) => setTimeout(resolve, ms));
}

function readHidden(prompt) {
    return new Promise((resolve, reject) => {
        const stdin = process.stdin;
        process.stdout.write(prompt);
        stdin.setRawMode(true);
        stdin.setEncoding("utf8");
        stdin.resume();
        let value = "";
        const finish = (callback) => {
            stdin.off("data", onData);
            stdin.setRawMode(false);
            stdin.pause();
            process.stdout.write("\n");
            callback();
        };
        const onData = (chunk) => {
            for (const char of chunk) {
                if (char === "\r" || char === "\n") {
                    finish(() => resolve(value));
                    return;
                }
                if (char === "\u0003") {
                    finish(() => reject(new Error("Cancelled")));
                    return;
                }
                if (char === "\b" || char === "\u007f") {
                    value = value.slice(0, -1);
                } else {
                    value += char;
                }
            }
        };
        stdin.on("data", onData);
    });
}

function readLine(prompt, signal) {
    return new Promise((resolve) => {
        const stdin = process.stdin;
        if (signal?.aborted) {
            resolve(null);
            return;
        }
        process.stdout.write(prompt);
        const isTypeAhead = createTypeAheadFilter({ windowMs: TYPE_AHEAD_WINDOW_MS, quietMs: PASTE_SETTLE_MS });
        let value = "";
        const finish = (answer) => {
            stdin.off("data", onData);
            signal?.removeEventListener("abort", onAbort);
            stdin.setRawMode(false);
            stdin.pause();
            process.stdout.write("\n");
            resolve(answer);
        };
        // コンソールの入力バッファに残った先行入力は、表示の直後に届く。直後の入力を無視し、利用者が表示を見る前の承認を防ぐ。
        const onData = (chunk) => {
            // 矢印キーなどの操作は、端末から ESC で始まるシーケンスとして届くため、入力に含めない。
            if (isTypeAhead() || chunk.startsWith("\u001b")) {
                return;
            }
            for (const char of chunk) {
                if (char === "\r" || char === "\n") {
                    finish(value.trim());
                    return;
                }
                // raw mode では Ctrl+C が SIGINT にならず \u0003 として届く。
                if (char === "\u0003") {
                    finish("");
                    return;
                }
                if (char === "\b" || char === "\u007f") {
                    const chars = Array.from(value);
                    const removed = chars.pop();
                    if (removed !== undefined) {
                        value = chars.join("");
                        process.stdout.write("\b \b".repeat(charDisplayWidth(removed)));
                    }
                } else if (!/[\p{Cc}\p{Cf}]/u.test(char)) {
                    value += char;
                    process.stdout.write(char);
                }
            }
        };
        const onAbort = () => finish(null);
        stdin.setRawMode(true);
        stdin.setEncoding("utf8");
        stdin.on("data", onData);
        signal?.addEventListener("abort", onAbort, { once: true });
        stdin.resume();
    });
}

function readMasked(prompt, signal) {
    return new Promise((resolve) => {
        const stdin = process.stdin;
        if (signal.aborted) {
            resolve({ status: "aborted" });
            return;
        }
        process.stdout.write(displaySafe(prompt));
        const isTypeAhead = createTypeAheadFilter({ windowMs: TYPE_AHEAD_WINDOW_MS, quietMs: PASTE_SETTLE_MS });
        const buffer = createSecretBuffer();
        let settleTimer = null;
        const finish = (result) => {
            clearTimeout(settleTimer);
            stdin.off("data", onData);
            signal.removeEventListener("abort", onAbort);
            stdin.setRawMode(false);
            stdin.pause();
            process.stdout.write("\n");
            resolve(result);
        };
        const onData = (chunk) => {
            // コンソールの入力バッファに残った先行入力は、表示の直後に届く。直後の入力を無視し、利用者が表示を見る前の誤入力を防ぐ。
            if (isTypeAhead()) {
                return;
            }
            process.stdout.write(buffer.feed(chunk));
            if (buffer.cancelled) {
                finish(buffer.result());
            } else if (buffer.submitted) {
                // 複数行の貼り付けは複数の data イベントに分かれて届くことがあるため、改行の直後で確定せず、後続の入力がないことを確かめる。
                clearTimeout(settleTimer);
                settleTimer = setTimeout(() => finish(buffer.result()), PASTE_SETTLE_MS);
            }
        };
        const onAbort = () => finish({ status: "aborted" });
        stdin.setRawMode(true);
        stdin.setEncoding("utf8");
        stdin.on("data", onData);
        signal.addEventListener("abort", onAbort, { once: true });
        stdin.resume();
    });
}

const INVALID_INPUT_MESSAGES = {
    multiline: "複数行の値は登録できません。もう一度入力してください。",
    control: "制御文字などの表示できない文字が含まれています。もう一度入力してください。",
};

async function readSecretInput(target, signal) {
    const label = targetLabel(target);
    say("", `${label} に保存する値を入力してください。何も入力せずに Enter を押すか、Ctrl+C を押すと、何も保存せずに中止します。`);
    while (true) {
        const result = await readMasked(`${label}: `, signal);
        if (result.status === "aborted") {
            say(CANCELLED_MESSAGE);
            return result;
        }
        resetIdleTimer();
        if (result.status === "entered") {
            say(`${Array.from(result.value).length} 文字の値を受け取りました。`);
            return result;
        }
        if (result.status === "cancelled") {
            say("入力を中止したため、何も保存しませんでした。");
            return result;
        }
        say(INVALID_INPUT_MESSAGES[result.problem]);
    }
}

function bwEnv(extra = {}) {
    // ロック状態の bw はマスターパスワードの入力を待って停止するため、BW_NOINTERACTION を指定し、入力を求めずに失敗させる。
    const env = { ...process.env, BW_NOINTERACTION: "true", ...extra };
    if (session) {
        env.BW_SESSION = session;
    }
    return env;
}

function runBw(args, { input, extraEnv } = {}) {
    return new Promise((resolve, reject) => {
        const child = spawn("bw", args, { env: bwEnv(extraEnv), stdio: ["pipe", "pipe", "pipe"], windowsHide: true });
        const stdout = [];
        const stderr = [];
        child.stdout.on("data", (chunk) => stdout.push(chunk));
        child.stderr.on("data", (chunk) => stderr.push(chunk));
        child.on("error", reject);
        child.on("close", (code) => resolve({
            code,
            stdout: Buffer.concat(stdout).toString("utf8"),
            stderr: Buffer.concat(stderr).toString("utf8").trim(),
        }));
        // 子プロセスが標準入力をすべて読み取る前に終了すると EPIPE が発生する。処理の成否は終了コードで判定する。
        child.stdin.on("error", () => {});
        child.stdin.end(input ?? "");
    });
}

async function checkedBw(args, options) {
    const result = await runBw(args, options);
    if (result.code !== 0) {
        say(`bw ${args[0]} が終了コード ${result.code} で失敗しました。bw の出力: ${result.stderr || "(なし)"}`);
        throw new Error(`bw ${args[0]} failed with exit code ${result.code}. See the bitwarden-vault window.`);
    }
    return result.stdout;
}

async function loadVault() {
    await checkedBw(["sync"]);
    const [items, folders] = await Promise.all([checkedBw(["list", "items"]), checkedBw(["list", "folders"])]);
    return { items: JSON.parse(items), folders: JSON.parse(folders) };
}

async function track(work) {
    workRunning = true;
    activeWork = work.catch(() => {});
    try {
        return await work;
    } finally {
        workRunning = false;
    }
}

function cancelRequest() {
    say(CANCELLED_MESSAGE);
    return { approved: false, cancelled: true, reason: null };
}

async function confirm(question, signal, { strict = false, rememberable = false } = {}) {
    say("");
    if (strict) {
        say(question, "実行する場合は yes と入力してください。それ以外の入力では実行しません。");
    } else if (rememberable) {
        say(
            `${question} [y/N/a]`,
            "  y: 今回だけ実行する",
            "  a: 実行し、このウィンドウを閉じるまで、同じ項目と送信先の組み合わせを自動で承認する",
            "  N: 実行しない (既定)",
        );
    } else {
        say(`${question} [y/N]`);
    }
    const answer = await readLine("> ", signal);
    if (answer === null || signal.aborted) {
        say("", CANCELLED_MESSAGE);
        return { approved: false, cancelled: true, reason: null };
    }
    resetIdleTimer();
    const remember = rememberable && answer.toLowerCase() === "a";
    const approved = strict ? answer === "yes" : remember || /^y(es)?$/i.test(answer);
    if (approved) {
        say("");
        if (remember) {
            say("承認しました。このウィンドウを閉じるまで、同じ項目と送信先の組み合わせは自動で承認されます。");
        }
        return { approved: true, remember, cancelled: false, reason: null };
    }
    say("", "実行しませんでした。");
    // 拒否の回答の直後に端末から届く改行の残りなどで理由の入力が閉じないよう、理由の入力にも先行入力の無視を適用する。
    const rawReason = await readLine("理由 (任意、Enter で省略)> ", signal);
    if (rawReason === null || signal.aborted) {
        say("", CANCELLED_MESSAGE);
        return { approved: false, cancelled: true, reason: null };
    }
    resetIdleTimer();
    const formatted = displaySafe(rawReason).trim();
    const reason = formatted.length > 0 ? formatted : null;
    if (reason !== null) {
        say(`理由: ${reason}`);
    }
    return { approved: false, remember: false, cancelled: false, reason };
}

function runWithSecret({ file, args, appendNewline }, secret) {
    return new Promise((resolve) => {
        say("--- コマンドの出力 (ここから) ---");
        const child = spawn(file, args, { stdio: ["pipe", "pipe", "pipe"], windowsHide: true });
        // 子プロセスの出力に含まれる端末の制御シーケンスで画面を書き換えられないよう、受け取って無害化してから表示する。
        // 受信の区切りで UTF-8 の複数バイトの文字が分断されるため、StringDecoder で復元する。
        for (const stream of [child.stdout, child.stderr]) {
            const decoder = new StringDecoder("utf8");
            stream.on("data", (chunk) => process.stdout.write(displaySafeOutput(decoder.write(chunk))));
            stream.on("end", () => process.stdout.write(displaySafeOutput(decoder.end())));
        }
        let timedOut = false;
        const timer = setTimeout(() => {
            timedOut = true;
            child.kill();
        }, COMMAND_TIMEOUT_MS);
        let settled = false;
        const settle = (code, message) => {
            if (settled) {
                return;
            }
            settled = true;
            clearTimeout(timer);
            say("--- コマンドの出力 (ここまで) ---", "");
            if (message) {
                say(message);
            }
            resolve(code);
        };
        child.on("error", (error) => settle(null, `コマンドを起動できませんでした (${error.message})。実行ファイルのパスを確認してください。`));
        child.on("close", (code) => settle(
            timedOut ? null : code,
            timedOut ? `コマンドが ${COMMAND_TIMEOUT_MS / 60000} 分以内に終了しなかったため、停止しました。` : undefined,
        ));
        // 子プロセスが標準入力をすべて読み取る前に終了すると EPIPE が発生する。処理の成否は終了コードで判定する。
        child.stdin.on("error", () => {});
        child.stdin.end(appendNewline ? `${secret}\n` : secret);
    });
}

const DETAIL_LABELS = {
    uris: "URI と判定方法",
    username: "ユーザー名",
    dates: "作成・更新日時",
    fields: "カスタムフィールドの名前・種別・値の有無",
    flags: "メモと TOTP の有無などの設定",
    sshKey: "SSH キーの公開鍵とフィンガープリント",
    card: "カードのブランド・名義人・有効期限・下 4 桁",
    passkeys: "パスキーの登録情報",
};

async function handleList({ search, details, client }) {
    const requested = listDetails(details);
    const { items, folders } = await loadVault();
    const summaries = summarizeItems(items, folders, requested).filter((item) => matchesSearch(item.name, search));
    const condition = matchesSearch("", search) ? "" : `検索語「${search}」に一致する`;
    const labels = ["名前", "フォルダ", "種別", ...requested.map((detail) => DETAIL_LABELS[detail])];
    say(`${condition}項目 ${summaries.length} 件の${labels.join("、")}を ${clientName(client)} に返しました。秘密値を含まないため、承認なしで実行しました。`);
    return { items: summaries };
}

async function handleCompare({ items: names, search, all, field, client }) {
    const fields = compareFields(field);
    assertItemSelection({ names, search, all }, { minNamed: 2 });
    const { items } = await loadVault();
    const selected = selectItems(items, { names, search, all }, { minNamed: 2 });
    const result = compareItems(selected, fields);
    say(
        `項目 ${result.itemCount} 件の ${fields.join("、")} を照合し、結果を ${clientName(client)} に返しました。秘密値を含まないため、承認なしで実行しました。`,
        ...fields.map((name) => `  ${name}: 一致グループ ${result.fields[name].groups.length} 件、未設定 ${result.fields[name].missing.length} 件`),
        ...(result.duplicateNames.length > 0 ? [`  同名の項目: ${result.duplicateNames.join("、")}`] : []),
    );
    return result;
}

function showContents(contents) {
    say(`■ ${contents.name}`);
    if (contents.notes !== null) {
        say("  メモ:", ...contents.notes.replace(/\r\n/g, "\n").split("\n").map((line) => `    ${line}`));
    }
    for (const field of contents.fields) {
        if (field.type === "text" && typeof field.value === "string" && field.value.length > 0) {
            say(`  フィールド ${field.name}: ${field.value}`);
        }
    }
    say("");
}

async function handleNotes({ items: names, search, all, reason, client }, signal) {
    const requester = clientName(client);
    const explanation = assertReason(reason);
    const { items } = await loadVault();
    if (signal.aborted) {
        return cancelRequest();
    }
    const selected = selectItems(items, { names, search, all });
    const contents = selected.map(noteContents);
    const pending = selected.filter((_, index) => needsNoteApproval(contents[index]));

    const emptyCount = selected.length - pending.length;
    sayDetails([
        ["対象", `${selected.length} 件 (うち、メモかテキストのフィールドに記入がある項目: ${pending.length} 件)`],
        [`${requester} の説明`, explanation],
    ]);
    if (pending.length === 0) {
        say("", `どの項目もメモとテキストのフィールドが空のため、承認なしで、空であることを ${requester} に渡しました。`);
        return { approved: true, items: contents };
    }
    say(
        "",
        ...(emptyCount > 0 ? [`メモとテキストのフィールドがどちらも空の ${emptyCount} 件は、空であることだけを ${requester} に渡します。`] : []),
        `メモかテキストのフィールドに記入がある ${pending.length} 件は、その内容を ${requester} に渡します。隠しフィールドの値は渡しません。`,
        "",
        `次の内容が ${requester} に渡されます。秘密値などが含まれていないか確認してから承認してください。`,
        "",
    );
    contents.filter(needsNoteApproval).forEach(showContents);
    // マスターパスワードの再要求は、利用者が特に慎重に扱う項目に設定するため、y ではなく yes の入力で承認させる。
    const strict = pending.some((item) => item.reprompt === 1);
    if (strict) {
        say("マスターパスワードの再要求が設定された項目が含まれています。", "");
    }
    say(
        `  ${strict ? "yes" : "y"}: 表示した内容と、空の項目の結果を渡す`,
        `  ${strict ? "それ以外" : "N"}: どの項目の内容も ${requester} に渡さない${strict ? "" : " (既定)"}`,
    );
    const { approved, cancelled, reason: rejectionReason } = await confirm(`この内容を ${requester} に渡しますか？`, signal, { strict });
    if (!approved) {
        if (!cancelled) {
            say(`どの項目の内容も ${requester} に渡していません。`);
        }
        return { approved: false, cancelled, reason: rejectionReason };
    }
    if (signal.aborted) {
        return cancelRequest();
    }
    say(emptyCount > 0
        ? `記入がある ${pending.length} 件の内容と、空の ${emptyCount} 件の結果を ${requester} に渡しました。`
        : `${pending.length} 件のメモとフィールドを ${requester} に渡しました。`);
    return { approved: true, items: contents };
}

function sayBlock(label, lines) {
    say(`  ${label}:`, ...lines.map((line) => `    ${line}`));
}

function notesLines(notes) {
    return typeof notes === "string" && notes.length > 0 ? notes.replace(/\r\n/g, "\n").split("\n") : ["(なし)"];
}

function sayInputNotice(prompts, requester) {
    if (prompts.length > 0) {
        say("", `承認すると、続けて ${prompts.map(targetLabel).join("、")} の値の入力を求めます。入力した値は ${requester} に渡しません。`);
    }
}

async function trackSave(work) {
    const saved = await track(work);
    if (!saved) {
        cancelRequest();
    }
    return saved;
}

async function handleEdit({
    item: itemName, rename, notes, appendNotes, uris, username, folder, noFolder,
    setFields, removeFields, prompts, clears, reason, client,
}, signal) {
    const requester = clientName(client);
    const explanation = assertReason(reason);
    const parsedUris = uris === undefined ? undefined : parseUris(uris);
    const secretChanges = parseSecretChanges({ setFields, removeFields, prompts, clears });
    const { items, folders } = await loadVault();
    if (signal.aborted) {
        return cancelRequest();
    }
    const item = findItemByName(items, itemName);
    const folderId = folderChange(folders, { folder, noFolder: noFolder === true });
    const changes = { name: rename, notes, appendNotes, uris: parsedUris, username, folderId };
    const preview = editItem(item, changes, secretChanges);
    if (rename !== undefined && items.some((other) => !other.deletedDate && other.id !== item.id && other.name === preview.name)) {
        throw new Error(`An item named ${JSON.stringify(preview.name)} already exists.`);
    }

    sayDetails([["項目", item.name], [`${requester} の説明`, explanation]]);
    say("");
    if (preview.name !== item.name) {
        sayBlock("名前 (変更前)", [item.name]);
        sayBlock("名前 (変更後)", [preview.name]);
    }
    if (preview.notes !== item.notes) {
        sayBlock("メモ (変更前)", notesLines(item.notes));
        sayBlock("メモ (変更後)", notesLines(preview.notes));
    }
    if (parsedUris !== undefined) {
        sayBlock("URI (変更前)", describeUris(item.login?.uris ?? []));
        sayBlock("URI (変更後)", describeUris(parsedUris));
    }
    if (username !== undefined) {
        sayBlock("ユーザー名 (変更前)", [item.login?.username || "(なし)"]);
        sayBlock("ユーザー名 (変更後)", [preview.login.username ?? "(なし)"]);
    }
    if (folderId !== undefined) {
        sayBlock("フォルダ (変更前)", [folderLabel(folders, item.folderId)]);
        sayBlock("フォルダ (変更後)", [folderLabel(folders, folderId)]);
    }
    for (const { label, before, after } of describeSecretChanges(item, secretChanges)) {
        sayBlock(`${label} (変更前)`, [before]);
        sayBlock(`${label} (変更後)`, [after]);
    }
    sayInputNotice(secretChanges.prompts, requester);
    const result = await approveAndSave({
        approve: () => confirm(`項目 ${item.name} をこの内容で変更しますか？`, signal),
        prompts: secretChanges.prompts,
        readSecret: (target) => readSecretInput(target, signal),
        signal,
        // bw edit item は項目全体を置き換える。承認を待つ間に別の端末で加えられた変更を上書きしないよう、同期してから更新日時を照合する。
        save: (inputs) => trackSave(saveIfUnchanged({
            item,
            signal,
            load: async () => {
                await checkedBw(["sync"]);
                return JSON.parse(await checkedBw(["get", "item", item.id]));
            },
            build: (current) => editItem(current, changes, secretChanges, inputs),
            write: (edited) => checkedBw(["edit", "item", item.id], { input: encodeItem(edited) }),
            onConflict: () => say("承認を待つ間に、この項目が別の場所で変更されたため、保存しませんでした。"),
        })),
    });
    if (!result.approved) {
        return result;
    }
    say(`項目 ${item.name} を変更しました。`);
    return { approved: true, name: preview.name };
}

// bw create と bw edit は、Base64 でエンコードされた JSON を入力として受け取る。
function encodeItem(item) {
    return Buffer.from(JSON.stringify(item)).toString("base64");
}

async function handleCreate({ name, folder, username, uris, notes, setFields, prompts, reason, client }, signal) {
    const requester = clientName(client);
    const explanation = assertReason(reason);
    assertItemName(name);
    const parsedUris = uris === undefined ? [] : parseUris(uris);
    const secretChanges = parseSecretChanges({ setFields, prompts });
    const { items, folders } = await loadVault();
    if (signal.aborted) {
        return cancelRequest();
    }
    if (items.some((item) => !item.deletedDate && item.name === name)) {
        throw new Error(`An item named ${JSON.stringify(name)} already exists.`);
    }
    const folderId = findFolderId(folders, folder);
    const base = buildLoginItem({ name, folderId, username, uris: parsedUris, notes, password: null });
    const additions = describeSecretChanges(base, secretChanges);

    sayDetails([
        ["項目名", name],
        ["フォルダ", folder ?? "(なし)"],
        ["ユーザー名", usernameValue(username) ?? "(なし)"],
        [`${requester} の説明`, explanation],
    ]);
    if (parsedUris.length > 0) {
        sayBlock("URI", describeUris(parsedUris));
    }
    if (typeof notes === "string" && notes.length > 0) {
        sayBlock("メモ", notesLines(notes));
    }
    additions.forEach(({ label, after }) => sayBlock(label, [after]));
    sayInputNotice(secretChanges.prompts, requester);
    const result = await approveAndSave({
        approve: () => confirm(`新しい項目 ${name} をこの内容で作成しますか？`, signal),
        prompts: secretChanges.prompts,
        readSecret: (target) => readSecretInput(target, signal),
        signal,
        save: (inputs) => trackSave(saveIfNameUnused({
            name,
            signal,
            loadItems: async () => {
                await checkedBw(["sync"]);
                return JSON.parse(await checkedBw(["list", "items"]));
            },
            build: () => applySecretChanges(base, secretChanges, inputs),
            write: (item) => checkedBw(["create", "item"], { input: encodeItem(item) }),
        })),
    });
    if (!result.approved) {
        return result;
    }
    say(`項目 ${name} を作成しました。`);
    return { approved: true, name };
}

async function handleReport({ checkExposed = false, client }) {
    // bw report password-health は既定で Have I Been Pwned へ照合を問い合わせるため、明示された場合に限って外部へ通信する。
    const args = ["report", "password-health"];
    if (checkExposed !== true) {
        args.push("--no-check-exposed");
    }
    await checkedBw(["sync"]);
    const report = summarizeHealth(JSON.parse(await checkedBw(args)), { exposed: checkExposed === true });
    const weak = report.filter((entry) => typeof entry.passwordStrength === "number" && entry.passwordStrength < 3).length;
    const reused = report.filter((entry) => typeof entry.reuseCount === "number" && entry.reuseCount > 1).length;
    say(
        `${report.length} 件のログイン項目について、パスワードの強度と使い回しの状況を ${clientName(client)} に返しました。パスワードそのものは返していません。`,
        `  強度が 3 未満: ${weak} 件、使い回し: ${reused} 件`,
    );
    if (checkExposed === true) {
        const exposed = report.filter((entry) => entry.exposed === true).length;
        say(`  既知の漏えいに該当: ${exposed} 件 (Have I Been Pwned に、パスワードのハッシュの先頭 5 文字を送って照合しました)`);
    }
    return { items: report };
}

async function handleSend({ item: itemName, target, options = {}, command, reason, client }, signal) {
    const requester = clientName(client);
    const explanation = assertReason(reason);
    const arbitrary = target === "command";
    const plan = arbitrary ? buildArbitraryCommand(command) : buildFixedCommand(target, options);
    const { items } = await loadVault();
    if (signal.aborted) {
        return cancelRequest();
    }
    const item = findItemByName(items, itemName);
    const secret = passwordOf(item);

    if (arbitrary) {
        say(
            `注意: ${requester} が組み立てたコマンドに秘密値を渡します。`,
            "悪意のあるコマンドや誤ったコマンドを実行すると、秘密値がファイルやネットワークへ漏れるおそれがあります。",
            "コマンド全体を確認してから承認してください。",
            "秘密値は、コマンドの起動後に標準入力として渡されます (末尾に改行を付けます)。",
            "",
        );
    }
    sayDetails([["項目", item.name], ...plan.summary, [`${requester} の説明`, explanation]]);

    const approvalKey = arbitrary ? null : JSON.stringify([item.id, plan.file, ...plan.args]);
    if (approvalKey !== null && rememberedApprovals.has(approvalKey)) {
        say("", "この項目と送信先の組み合わせは承認済みのため、自動で承認しました。");
    } else {
        const { approved, remember, cancelled, reason: rejectionReason } = await confirm(plan.question, signal, { strict: arbitrary, rememberable: !arbitrary });
        if (!approved) {
            return { approved: false, cancelled, reason: rejectionReason };
        }
        if (remember) {
            rememberedApprovals.add(approvalKey);
        }
    }
    if (signal.aborted) {
        return cancelRequest();
    }

    const exitCode = await track(runWithSecret(plan, secret));
    if (exitCode === 0) {
        say(plan.done);
    } else if (exitCode !== null) {
        say(`${plan.action}に失敗しました (終了コード ${exitCode})。`);
    }
    return { approved: true, exitCode };
}

async function handleGenerate({
    name,
    folder,
    username,
    uris,
    notes,
    length,
    uppercase,
    lowercase,
    number,
    special,
    passphrase,
    words,
    separator,
    capitalize,
    includeNumber,
    reason,
    client,
}, signal) {
    const explanation = assertReason(reason);
    assertItemName(name);
    const args = generateArgs({ length, uppercase, lowercase, number, special, passphrase, words, separator, capitalize, includeNumber });
    const parsedUris = uris === undefined ? [] : parseUris(uris);
    const { items, folders } = await loadVault();
    if (signal.aborted) {
        return cancelRequest();
    }
    if (items.some((item) => !item.deletedDate && item.name === name)) {
        throw new Error(`An item named ${JSON.stringify(name)} already exists.`);
    }
    const folderId = findFolderId(folders, folder);

    sayDetails([
        ["項目名", name],
        ["フォルダ", folder ?? "(なし)"],
        ["ユーザー名", usernameValue(username) ?? "(なし)"],
        ["生成する値", `${args.slice(1).join(" ")} (bw generate のオプション)`],
        [`${clientName(client)} の説明`, explanation],
    ]);
    if (parsedUris.length > 0) {
        sayBlock("URI", describeUris(parsedUris));
    }
    if (typeof notes === "string" && notes.length > 0) {
        sayBlock("メモ", notesLines(notes));
    }
    const { approved, cancelled, reason: rejectionReason } = await confirm(`新しい項目 ${name} を作成し、生成した値を保存しますか？`, signal);
    if (!approved) {
        return { approved: false, cancelled, reason: rejectionReason };
    }
    if (signal.aborted) {
        return cancelRequest();
    }

    const saved = await track((async () => {
        const password = (await checkedBw(args)).trim();
        // bw create は Base64 でエンコードされた JSON を入力として受け取る。
        const encoded = Buffer.from(JSON.stringify(buildLoginItem({ name, folderId, username, uris: parsedUris, notes, password }))).toString("base64");
        if (signal.aborted) {
            return false;
        }
        await checkedBw(["create", "item"], { input: encoded });
        return true;
    })());
    if (!saved) {
        return cancelRequest();
    }
    say(`項目 ${name} を作成し、生成した値をパスワードとして保存しました。値は ${clientName(client)} に返していません。`);
    return { approved: true, name };
}

async function handleFolders({ client }) {
    const { items, folders } = await loadVault();
    const summary = summarizeFolders(items, folders);
    say(`フォルダ ${summary.folders.length} 件の名前と項目数を ${clientName(client)} に返しました。秘密値を含まないため、承認なしで実行しました。`);
    return summary;
}

async function handleFolderCreate({ name, reason, client }, signal) {
    const explanation = assertReason(reason);
    assertNewFolderName([], name);
    const { folders } = await loadVault();
    if (signal.aborted) {
        return cancelRequest();
    }
    const folderName = assertNewFolderName(folders, name);

    sayDetails([["作成するフォルダ", folderName], [`${clientName(client)} の説明`, explanation]]);
    const { approved, cancelled, reason: rejectionReason } = await confirm(`フォルダ ${folderName} を作成しますか？`, signal);
    if (!approved) {
        return { approved: false, cancelled, reason: rejectionReason };
    }
    if (signal.aborted) {
        return cancelRequest();
    }

    const saved = await track((async () => {
        // 承認を待つ間に別の場所で同名のフォルダが作られた場合に、同名のフォルダを重複して作らないよう、同期してから照合する。
        await checkedBw(["sync"]);
        assertNewFolderName(JSON.parse(await checkedBw(["list", "folders"])), folderName);
        const encoded = Buffer.from(JSON.stringify({ name: folderName })).toString("base64");
        if (signal.aborted) {
            return false;
        }
        await checkedBw(["create", "folder"], { input: encoded });
        return true;
    })());
    if (!saved) {
        return cancelRequest();
    }
    say(`フォルダ ${folderName} を作成しました。`);
    return { approved: true, name: folderName };
}

async function handleMove({ items: names, folder, noFolder, reason, client }, signal) {
    const explanation = assertReason(reason);
    uniqueNames(names);
    if ((folder === undefined) === (noFolder !== true)) {
        throw new Error("Give exactly one of --folder or --no-folder to choose the destination.");
    }
    const { items, folders } = await loadVault();
    if (signal.aborted) {
        return cancelRequest();
    }
    const selected = names.map((name) => findItemByName(items, name));
    const folderId = folderChange(folders, { folder, noFolder: noFolder === true });
    const destination = folderLabel(folders, folderId);
    const { targets, unchanged } = partitionMove(selected, folderId);

    sayDetails([
        ["移動先", destination],
        ["対象", `${targets.length} 件`],
        [`${clientName(client)} の説明`, explanation],
    ]);
    say("");
    targets.forEach((item) => say(`  ${item.name} (現在のフォルダ: ${folderLabel(folders, item.folderId)})`));
    if (unchanged.length > 0) {
        say("", `次の ${unchanged.length} 件はすでに移動先にあるため、変更しません。`, ...unchanged.map((name) => `  ${name}`));
    }
    if (targets.length === 0) {
        return { approved: true, moved: [], unchanged };
    }
    const { approved, cancelled, reason: rejectionReason } = await confirm(`${targets.length} 件の項目をフォルダ ${destination} へ移動しますか？`, signal);
    if (!approved) {
        return { approved: false, cancelled, reason: rejectionReason };
    }
    if (signal.aborted) {
        return cancelRequest();
    }

    const moved = [];
    const saved = await track((async () => {
        // 1 件でも別の場所で変更されていれば、どの項目も保存しない。保存の途中で失敗した場合に備え、保存済みの項目を記録する。
        await checkedBw(["sync"]);
        const latest = JSON.parse(await checkedBw(["list", "items"]));
        const changed = changedItems(targets, latest);
        const current = targets.map((item) => latest.find((other) => other.id === item.id));
        if (changed.length > 0) {
            say("承認を待つ間に、次の項目が別の場所で変更されたため、どの項目も移動しませんでした。", ...changed.map((name) => `  ${name}`));
            throw new Error(`Items were changed elsewhere while waiting for approval: ${changed.map((name) => JSON.stringify(name)).join(", ")}. Nothing was moved. Run move again.`);
        }
        if (signal.aborted) {
            return false;
        }
        for (const [index, item] of targets.entries()) {
            try {
                const encoded = Buffer.from(JSON.stringify(applyEdit(current[index], { folderId }))).toString("base64");
                await checkedBw(["edit", "item", item.id], { input: encoded });
            } catch (error) {
                say(`項目 ${item.name} の移動に失敗したため、残りの項目を移動しませんでした。移動済み: ${moved.length} 件`);
                throw new Error(`${error.message} Moved before the failure: ${moved.map((name) => JSON.stringify(name)).join(", ") || "(none)"}.`);
            }
            moved.push(item.name);
        }
        return true;
    })());
    if (!saved) {
        return cancelRequest();
    }
    say(`${moved.length} 件の項目をフォルダ ${destination} へ移動しました。`);
    return { approved: true, moved, unchanged };
}

const ROUTES = {
    "/status": async () => ({ unlocked: true, idleTimeoutMinutes: idleLimitMinutes }),
    "/list": handleList,
    "/compare": handleCompare,
    "/folders": handleFolders,
    "/send": handleSend,
    "/generate": handleGenerate,
    "/create": handleCreate,
    "/notes": handleNotes,
    "/edit": handleEdit,
    "/move": handleMove,
    "/folder-create": handleFolderCreate,
    "/report": handleReport,
    "/stop": async ({ client }) => {
        setImmediate(() => shutdown(`${clientName(client)} から終了のリクエストを受けたため`));
        return { stopping: true };
    },
};

const ROUTE_TITLES = {
    "/list": "項目一覧の取得リクエスト",
    "/compare": "秘密値の一致照合リクエスト",
    "/send": "秘密値の送信リクエスト",
    "/generate": "秘密値の生成・保存リクエスト",
    "/create": "項目の作成リクエスト",
    "/notes": "メモとフィールドの値の読み取りリクエスト",
    "/edit": "項目の変更リクエスト",
    "/folders": "フォルダ一覧の取得リクエスト",
    "/move": "項目のフォルダの一括移動リクエスト",
    "/folder-create": "フォルダの作成リクエスト",
    "/report": "パスワードの健全性の報告リクエスト",
};

function resetIdleTimer() {
    clearTimeout(idleTimer);
    idleTimer = setTimeout(() => shutdown(`${idleLimitMinutes} 分間操作がなかったため`, { idle: true }), idleLimitMinutes * 60 * 1000);
}

function isAuthorized(request, port) {
    const expected = Buffer.from(`Bearer ${token}`);
    const actual = Buffer.from(request.headers.authorization ?? "");
    // ブラウザは Web ページからの要求に Origin ヘッダーを付与する。Origin 付きの要求や、Host ヘッダーが待ち受けアドレスと異なる要求（DNS rebinding）を拒否する。
    return request.headers.origin === undefined
        && request.headers.host === `127.0.0.1:${port}`
        && actual.length === expected.length
        && timingSafeEqual(actual, expected);
}

function readBody(request) {
    return new Promise((resolve, reject) => {
        const chunks = [];
        let size = 0;
        request.on("data", (chunk) => {
            size += chunk.length;
            if (size > MAX_BODY_BYTES) {
                reject(new Error("Request body is too large."));
                request.destroy();
                return;
            }
            chunks.push(chunk);
        });
        request.on("end", () => {
            try {
                resolve(chunks.length === 0 ? {} : JSON.parse(Buffer.concat(chunks).toString("utf8")));
            } catch {
                reject(new Error("Request body is not valid JSON."));
            }
        });
        request.on("error", reject);
        request.on("close", () => reject(new Error("The request was cancelled.")));
    });
}

function respond(response, status, body) {
    if (response.destroyed) {
        return;
    }
    response.writeHead(status, { "Content-Type": "application/json" });
    response.end(JSON.stringify(body));
}

function handleRequest(request, response, port) {
    if (!isAuthorized(request, port)) {
        respond(response, 403, { ok: false, error: "Forbidden." });
        return;
    }
    const route = ROUTES[request.url];
    if (request.method !== "POST" || !route) {
        respond(response, 404, { ok: false, error: "Not found." });
        return;
    }
    // ServerResponse の close は正常に応答し終えたときにも発生するため、応答を書き終える前の close だけを切断とみなす。
    const disconnected = new AbortController();
    response.on("close", () => {
        if (!response.writableEnded) {
            disconnected.abort();
        }
    });
    const signal = AbortSignal.any([disconnected.signal, shutdownController.signal]);
    const body = readBody(request);
    body.catch(() => {});
    const title = ROUTE_TITLES[request.url];
    const execute = async () => {
        const payload = await body;
        if (signal.aborted) {
            throw new Error("The request was cancelled.");
        }
        if (title) {
            section(`${title} (${clientName(payload.client)})`);
        }
        return route(payload, signal);
    };
    let task;
    if (IMMEDIATE_ROUTES.has(request.url)) {
        task = execute();
    } else {
        task = queue.then(execute);
        queue = task.catch(() => {});
    }
    task.then(
        (result) => respond(response, 200, { ok: true, ...result }),
        (error) => {
            if (signal.aborted) {
                respond(response, 200, { ok: true, approved: false, cancelled: true, reason: null });
                return;
            }
            say(`リクエストを処理できませんでした。理由: ${error.message}`);
            respond(response, 400, { ok: false, error: error.message });
        },
    );
}

function createStateFile() {
    try {
        writeFileSync(STATE_FILE, JSON.stringify({ pid: process.pid, ready: false, unlockBy: Date.now() + idleLimitMinutes * 60 * 1000 }), { flag: "wx", mode: 0o600 });
        return true;
    } catch (error) {
        if (error.code === "EEXIST") {
            return false;
        }
        throw error;
    }
}

async function isStale(state) {
    if (!state || state.expired || !isProcessAlive(state.pid)) {
        return true;
    }
    return state.ready === true && !(await canConnect(state.port));
}

async function claimStateFile() {
    mkdirSync(dirname(STATE_FILE), { recursive: true });
    if (createStateFile()) {
        return true;
    }
    if (!(await isStale(readState()))) {
        return false;
    }
    rmSync(STATE_FILE, { force: true });
    return createStateFile();
}

function removeOwnStateFile() {
    if (readState()?.pid === process.pid) {
        rmSync(STATE_FILE, { force: true });
    }
}

function replaceStateFile(state) {
    // 付属スクリプトと他の仲介プロセスが状態ファイルを読むため、書き込み途中の内容を読まれないよう、別名で書いてから置き換える。
    const pending = `${STATE_FILE}.${process.pid}.tmp`;
    writeFileSync(pending, JSON.stringify(state), { mode: 0o600 });
    renameSync(pending, STATE_FILE);
}

function lockAndClose(reason, { idle }) {
    const expired = idle && !session;
    if (session) {
        const result = spawnSync("bw", ["lock"], { env: bwEnv(), stdio: "ignore", windowsHide: true });
        session = null;
        say(result.status === 0
            ? `${reason}、保管庫をロックしました。`
            : `${reason}、終了します。ただし、保管庫をロックできませんでした (bw lock が失敗しました)。ターミナルで bw lock を実行してください。`);
    } else {
        say(`${reason}、終了します。`);
    }
    if (expired && readState()?.pid === process.pid) {
        replaceStateFile({ pid: process.pid, ready: false, expired: true });
    } else {
        removeOwnStateFile();
    }
    say(workRunning ? "実行中のコマンドが終わってから、このウィンドウを閉じます。" : "このウィンドウは 3 秒後に閉じます。");
    // stop の HTTP 応答を返し終え、利用者がウィンドウの最終表示を確認できるまで待機してから終了する。
    activeWork.then(() => delay(CLOSE_DELAY_MS)).then(() => process.exit(0));
}

function shutdown(reason, { immediate = false, idle = false } = {}) {
    if (shuttingDown) {
        return;
    }
    shuttingDown = true;
    shutdownController.abort();
    clearTimeout(idleTimer);
    server?.close();
    section("終了");
    if (immediate || !workRunning) {
        lockAndClose(reason, { idle });
        return;
    }
    say("実行中の処理が終わってから、保管庫をロックして終了します。");
    activeWork.then(() => lockAndClose(reason, { idle }));
}

async function unlock() {
    const status = JSON.parse(await checkedBw(["status"]));
    if (status.status === "unauthenticated") {
        say(
            "Bitwarden にログインしていないため、保管庫のロックを解除できません。",
            "ターミナルで bw login を実行してから、このウィンドウをもう一度起動してください。",
        );
        return false;
    }
    for (let attempt = 1; attempt <= MAX_UNLOCK_ATTEMPTS; attempt += 1) {
        const password = await readHidden("Bitwarden のマスターパスワード: ");
        // 引数で指定するとプロセス一覧に露出するため、--passwordenv で環境変数から渡す。
        const result = await runBw(["unlock", "--passwordenv", "BITWARDEN_VAULT_MASTER_PASSWORD", "--raw"], {
            extraEnv: { BITWARDEN_VAULT_MASTER_PASSWORD: password },
        });
        if (result.code === 0 && result.stdout.trim().length > 0) {
            session = result.stdout.trim();
            return true;
        }
        say(`保管庫のロックを解除できませんでした (${attempt}/${MAX_UNLOCK_ATTEMPTS} 回目)。マスターパスワードが正しいか確認してください。`, "");
    }
    say(`${MAX_UNLOCK_ATTEMPTS} 回続けてロックを解除できなかったため、終了します。`);
    return false;
}

async function closeAfterEnter() {
    await readLine("Enter キーを押すと、このウィンドウを閉じます。");
    process.exit(1);
}

async function main() {
    process.title = "bitwarden-vault";
    say(
        `${clientName(process.argv[2])} がこのウィンドウを起動しました。`,
        "このウィンドウで、Bitwarden の保管庫のロック解除と、秘密値の送信や保存、項目の内容の読み取りや変更の承認を行います。",
        "",
    );
    idleLimitMinutes = idleMinutes(process.argv[3]);
    if (idleLimitMinutes !== DEFAULT_IDLE_MINUTES) {
        say(
            `注意: 利用者の指示により、このウィンドウは ${idleLimitMinutes} 分間操作がなければ保管庫をロックします (既定は ${DEFAULT_IDLE_MINUTES} 分)。`,
            "心当たりがない場合は、マスターパスワードを入力せずにこのウィンドウを閉じてください。",
            "",
        );
    }
    if (!(await claimStateFile())) {
        say("別の bitwarden-vault のウィンドウが既に起動しているため、終了します。既に開いているウィンドウを使ってください。");
        await closeAfterEnter();
    }
    say(`${idleLimitMinutes} 分以内にマスターパスワードを入力しない場合は、このウィンドウが閉じます。`, "");
    resetIdleTimer();
    if (!(await unlock())) {
        removeOwnStateFile();
        await closeAfterEnter();
    }

    server = createServer((request, response) => handleRequest(request, response, server.address().port));
    await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
    const { port } = server.address();
    replaceStateFile({ port, token, pid: process.pid, ready: true });
    resetIdleTimer();
    say(
        "",
        "保管庫のロックを解除しました。リクエストを待っています。",
        `${idleLimitMinutes} 分間操作がない場合は、保管庫がロックされ、このウィンドウが閉じます。このウィンドウを閉じた場合も、保管庫がロックされます。`,
    );
}

for (const signal of ["SIGINT", "SIGHUP", "SIGBREAK", "SIGTERM"]) {
    process.on(signal, () => shutdown("終了の操作を受けたため", { immediate: true }));
}

main().catch((error) => {
    say(`仲介プロセスを開始できませんでした。理由: ${error.message}`);
    shutdown("エラーが発生したため", { immediate: true });
});
