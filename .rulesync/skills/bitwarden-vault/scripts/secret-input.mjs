// ECMA-48 の CSI と、SS3 で始まるシーケンス。キーリピートでは、複数のシーケンスが 1 つの data イベントにまとまって届くことがある。
const KEY_SEQUENCES = /^(?:\u001b(?:\[[0-?]*[ -/]*[@-~]|O[ -~]))+$/;

export function createTypeAheadFilter({ windowMs, quietMs, now = Date.now }) {
    let ignoreUntil = now() + windowMs;
    return () => {
        const receivedAt = now();
        if (receivedAt >= ignoreUntil) {
            return false;
        }
        // 貼り付けは複数の data イベントに分かれて届くことがあるため、入力が途切れるまで無視を続ける。
        ignoreUntil = Math.max(ignoreUntil, receivedAt + quietMs);
        return true;
    };
}

export function createSecretBuffer() {
    let chars = [];
    let submitted = false;
    let previous = null;
    let invalid = null;
    let cancelled = false;
    return {
        feed(chunk) {
            // 矢印キーなどの操作は、端末から ESC で始まるシーケンスとして届くため、入力に含めない。改行の後に届いたものは、貼り付けた 2 行目以降の内容と区別できないため、無視しない。
            if (!submitted && KEY_SEQUENCES.test(chunk)) {
                return "";
            }
            let echo = "";
            for (const char of chunk) {
                // raw mode では Ctrl+C が SIGINT にならず \u0003 として届く。
                if (char === "\u0003") {
                    cancelled = true;
                    return echo;
                }
                // CRLF の \r と \n は、別の data イベントに分かれて届くことがある。
                const endsCrLf = previous === "\r" && char === "\n";
                previous = char;
                if (submitted) {
                    if (!endsCrLf) {
                        invalid = "multiline";
                    }
                } else if (char === "\r" || char === "\n") {
                    submitted = true;
                // Unicode の行区切りと段落区切りは、分類が Zl と Zp であり、Cc と Cf の検査に該当しない。
                } else if (char === "\u2028" || char === "\u2029") {
                    invalid = "multiline";
                } else if (char === "\b" || char === "\u007f") {
                    if (chars.pop() !== undefined) {
                        echo += "\b \b";
                    }
                } else if (/[\p{Cc}\p{Cf}]/u.test(char)) {
                    invalid = "control";
                } else {
                    chars.push(char);
                    echo += "*";
                }
            }
            return echo;
        },
        get cancelled() {
            return cancelled;
        },
        get submitted() {
            return submitted;
        },
        result() {
            if (cancelled) {
                return { status: "cancelled" };
            }
            if (invalid) {
                return { status: "invalid", problem: invalid };
            }
            return chars.length === 0 ? { status: "cancelled" } : { status: "entered", value: chars.join("") };
        },
    };
}

const ABORTED = { approved: false, cancelled: true, reason: null };

export async function approveAndSave({ approve, prompts, readSecret, signal, save }) {
    const { approved, cancelled, reason } = await approve();
    if (!approved) {
        return { approved: false, cancelled, reason };
    }
    const inputs = new Map();
    for (const target of prompts) {
        if (signal.aborted) {
            return ABORTED;
        }
        const entry = await readSecret(target);
        if (entry.status === "aborted") {
            return ABORTED;
        }
        if (entry.status !== "entered") {
            return { approved: false, cancelled: false, inputCancelled: true, reason: null };
        }
        inputs.set(target.key, entry.value);
    }
    if (signal.aborted) {
        return ABORTED;
    }
    if (!(await save(inputs))) {
        return ABORTED;
    }
    return { approved: true };
}

async function writeUnlessAborted(item, { write, signal }) {
    if (signal.aborted) {
        return false;
    }
    await write(item);
    return true;
}

export async function saveIfUnchanged({ item, load, build, write, signal, onConflict = () => {} }) {
    const current = await load();
    if (current.revisionDate !== item.revisionDate) {
        onConflict();
        throw new Error(`Item ${JSON.stringify(item.name)} was changed elsewhere while waiting for approval. Run edit again.`);
    }
    return writeUnlessAborted(build(current), { write, signal });
}

// Bitwarden は同名の項目を許容するため、承認や入力を待つ間に別の場所で同名の項目が作られていないか、同期後に照合する。
export async function saveIfNameUnused({ name, loadItems, build, write, signal }) {
    const items = await loadItems();
    if (items.some((item) => !item.deletedDate && item.name === name)) {
        throw new Error(`An item named ${JSON.stringify(name)} already exists.`);
    }
    return writeUnlessAborted(build(), { write, signal });
}
