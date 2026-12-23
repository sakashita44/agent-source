export function createSecretBuffer() {
    let chars = [];
    let submitted = false;
    let invalid = null;
    let cancelled = false;
    return {
        feed(chunk) {
            // 矢印キーなどの操作は、端末から ESC で始まるシーケンスとして届くため、入力に含めない。
            if (chunk.startsWith("\u001b")) {
                return "";
            }
            let echo = "";
            for (const char of chunk) {
                // raw mode では Ctrl+C が SIGINT にならず \u0003 として届く。
                if (char === "\u0003") {
                    cancelled = true;
                    return echo;
                }
                if (char === "\r" || char === "\n") {
                    submitted = true;
                } else if (submitted) {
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
    await save(inputs);
    return { approved: true };
}

export async function saveIfUnchanged({ item, load, build, write, onConflict = () => {} }) {
    const current = await load();
    if (current.revisionDate !== item.revisionDate) {
        onConflict();
        throw new Error(`Item ${JSON.stringify(item.name)} was changed elsewhere while waiting for approval. Run edit again.`);
    }
    await write(build(current));
}

// Bitwarden は同名の項目を許容するため、承認や入力を待つ間に別の場所で同名の項目が作られていないか、同期後に照合する。
export async function saveIfNameUnused({ name, loadItems, build, write }) {
    const items = await loadItems();
    if (items.some((item) => !item.deletedDate && item.name === name)) {
        throw new Error(`An item named ${JSON.stringify(name)} already exists.`);
    }
    await write(build());
}
