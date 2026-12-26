import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { collectUnresolvedThreads, parseArguments } from "../../../.rulesync/skills/pr-merge/scripts/list-unresolved-threads.mjs";

const SCRIPT_PATH = fileURLToPath(
    new URL("../../../.rulesync/skills/pr-merge/scripts/list-unresolved-threads.mjs", import.meta.url),
);

function page(nodes, { hasNextPage = false, endCursor = null } = {}) {
    return {
        data: {
            repository: {
                pullRequest: {
                    reviewThreads: { pageInfo: { hasNextPage, endCursor }, nodes },
                },
            },
        },
    };
}

function thread({ isResolved = false, isOutdated = false, path = "src/a.ts", line = 10, body = "要確認", login = "reviewer" } = {}) {
    return {
        isResolved,
        isOutdated,
        path,
        line,
        comments: { nodes: [{ url: "https://example.invalid/1", body, author: { login } }] },
    };
}

test("未解決スレッドだけを返す", async () => {
    const unresolved = await collectUnresolvedThreads({
        owner: "o", name: "n", number: 1,
        runGh: async () => page([thread({ isOutdated: true }), thread({ isResolved: true, path: "src/b.ts" }), thread({ path: "src/c.ts" })]),
    });

    assert.deepEqual(unresolved.map((entry) => [entry.path, entry.outdated]), [["src/a.ts", true], ["src/c.ts", false]]);
    assert.deepEqual(unresolved[0], {
        path: "src/a.ts",
        line: 10,
        outdated: true,
        author: "reviewer",
        url: "https://example.invalid/1",
        excerpt: "要確認",
    });
});

test("複数ページを最後までたどる", async () => {
    const pages = [
        page([thread({ path: "src/a.ts" })], { hasNextPage: true, endCursor: "cursor-1" }),
        page([thread({ path: "src/b.ts" })]),
    ];
    const seenCursors = [];

    const unresolved = await collectUnresolvedThreads({
        owner: "o", name: "n", number: 1,
        runGh: async ({ cursor }) => {
            seenCursors.push(cursor);
            return pages.shift();
        },
    });

    assert.deepEqual(unresolved.map((entry) => entry.path), ["src/a.ts", "src/b.ts"]);
    assert.deepEqual(seenCursors, [null, "cursor-1"]);
});

test("APIエラーを握りつぶさない", async () => {
    await assert.rejects(
        collectUnresolvedThreads({
            owner: "o", name: "n", number: 1,
            runGh: async () => { throw new Error("gh: HTTP 401"); },
        }),
        /HTTP 401/,
    );
});

test("reviewThreadsを含まない応答を失敗として扱う", async () => {
    await assert.rejects(
        collectUnresolvedThreads({
            owner: "o", name: "n", number: 1,
            runGh: async () => ({ data: { repository: null } }),
        }),
        /reviewThreads/,
    );
});

test("引数を解釈する", () => {
    assert.deepEqual(parseArguments(["--repo", "owner/name", "--pr", "1"]), { owner: "owner", name: "name", number: 1 });
    assert.deepEqual(parseArguments(["--repo", "owner/name", "--pr", "102"]), { owner: "owner", name: "name", number: 102 });
});

test("不正な引数を拒否する", () => {
    assert.throws(() => parseArguments(["--repo", "ownername", "--pr", "12"]), /owner/);
    assert.throws(() => parseArguments(["--repo", "owner/name", "--pr", "0"]), /positive integer/);
    assert.throws(() => parseArguments(["--repo", "owner/name", "--pr", "135abc"]), /positive integer/);
    assert.throws(() => parseArguments(["--repo", "owner/name", "--pr", "12.0"]), /positive integer/);
    assert.throws(() => parseArguments(["--repo", "owner/name", "--pr", "-1"]), /positive integer/);
    assert.throws(() => parseArguments(["--repo", "owner/name", "--pr", "+12"]), /positive integer/);
    assert.throws(() => parseArguments(["--repo", "owner/name", "--pr", " 12"]), /positive integer/);
    assert.throws(() => parseArguments(["--repo", "owner/name", "--pr", "9007199254740992"]), /positive integer/);
    assert.throws(() => parseArguments(["--repo", "owner/name"]), /Usage/);
});

test("CLI: 不正な --pr 引数ではエラーを出力し終了コード 1 で終了する", () => {
    const result = spawnSync(
        process.execPath,
        [SCRIPT_PATH, "--repo", "owner/name", "--pr", "135abc"],
        { encoding: "utf8" },
    );

    assert.equal(result.status, 1);
    assert.match(result.stderr, /--pr must be a positive integer/);
});
