import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import {
    assertAllowedUrl,
    buildFetchRequest,
    executeRequests,
    parseCliArgs,
    parseSecret,
    redactSecret,
    runCli,
} from "../../../.rulesync/skills/literature-research/scripts/literature-api.mjs";

const OPENALEX_URL = "https://api.openalex.org/works/https://doi.org/10.1038/nature12373";
const S2_BATCH_URL = "https://api.semanticscholar.org/graph/v1/paper/batch?fields=title,abstract";
const S2_REC_URL = "https://api.semanticscholar.org/recommendations/v1/papers/forpaper/CorpusID:123";
const NCBI_URL = "https://eutils.ncbi.nlm.nih.gov/entrez/eutils/esearch.fcgi?db=pubmed&term=gait&retmode=json";

function makeTempDir(t) {
    const directory = mkdtempSync(join(tmpdir(), "literature-api-test-"));
    t.after(() => rmSync(directory, { recursive: true, force: true }));
    return directory;
}

function writeTempFile(t, name, content) {
    const filePath = join(makeTempDir(t), name);
    writeFileSync(filePath, content, "utf8");
    return filePath;
}

// https://developers.openalex.org/
// https://api.semanticscholar.org/api-docs/graph
// https://www.ncbi.nlm.nih.gov/books/NBK25497/
test("各プロバイダの公式エンドポイント URL を許可する", () => {
    assert.equal(assertAllowedUrl("openalex", OPENALEX_URL).href, OPENALEX_URL);
    assert.equal(assertAllowedUrl("semantic-scholar", S2_BATCH_URL).href, S2_BATCH_URL);
    assert.equal(assertAllowedUrl("semantic-scholar", S2_REC_URL).href, S2_REC_URL);
    assert.equal(assertAllowedUrl("ncbi", NCBI_URL).href, NCBI_URL);
});

test("プロバイダ外・許可パス外・非 HTTPS・認証情報や api_key 埋込 URL を拒否する", () => {
    const cases = [
        ["openalex", S2_BATCH_URL],
        ["openalex", "http://api.openalex.org/works"],
        ["openalex", "https://api.openalex.org.example.com/works"],
        ["openalex", "https://sub.api.openalex.org/works"],
        ["openalex", "https://api.openalex.org:8443/works"],
        ["openalex", "https://user@api.openalex.org/works"],
        ["openalex", "https://:pass@api.openalex.org/works"],
        ["openalex", "https://api.openalex.org/works?api_key=leaked"],
        ["semantic-scholar", "https://api.semanticscholar.org/datasets/v1/release"],
        ["semantic-scholar", "https://api.semanticscholar.org/graph/v1beta/paper"],
        ["semantic-scholar", "https://api.semanticscholar.org/graph/v1/%2e%2e/datasets/v1"],
        ["ncbi", "https://eutils.ncbi.nlm.nih.gov/other/path"],
        ["ncbi", "https://eutils.ncbi.nlm.nih.gov/entrez/eutils/../other"],
        ["ncbi", "https://eutils.ncbi.nlm.nih.gov/entrez/eutils/esearch.fcgi?api_key=leaked"],
        ["unknown", OPENALEX_URL],
        ["openalex", "not a url"],
    ];
    for (const [provider, url] of cases) {
        assert.throws(() => assertAllowedUrl(provider, url), Error, `${provider}: ${url}`);
    }
});

test("プロバイダごとの認証注入方式と redirect: manual を適用する", () => {
    const secret = "secret/key+1";

    const oa = buildFetchRequest("openalex", { method: "GET", url: OPENALEX_URL }, secret);
    assert.equal(new URL(oa.url).searchParams.get("api_key"), secret);
    assert.equal(oa.init.headers["x-api-key"], undefined);
    assert.equal(oa.init.headers["Content-Type"], undefined);
    assert.equal(oa.init.redirect, "manual");

    const s2 = buildFetchRequest("semantic-scholar", {
        method: "POST",
        url: S2_BATCH_URL,
        body: '{"ids":["DOI:10.1000/test"]}',
    }, secret);
    assert.equal(s2.url, S2_BATCH_URL);
    assert.equal(s2.init.headers["Content-Type"], "application/json");
    assert.equal(s2.init.headers["x-api-key"], secret);
    assert.equal(s2.init.redirect, "manual");

    const ncbi = buildFetchRequest("ncbi", { method: "GET", url: NCBI_URL }, secret);
    const ncbiParams = new URL(ncbi.url).searchParams;
    assert.equal(ncbiParams.get("api_key"), secret);
    assert.equal(ncbiParams.get("db"), "pubmed");
    assert.equal(ncbiParams.get("term"), "gait");
    assert.equal(ncbiParams.get("retmode"), "json");
    assert.equal(ncbi.init.headers["x-api-key"], undefined);
    assert.equal(ncbi.init.redirect, "manual");
});

test("単発・バッチ双方の事前検証で不正な URL・メソッド・JSON 本文・引数競合を拒否する", (t) => {
    const validBody = writeTempFile(t, "valid.json", '{"ids":["CorpusID:1"]}');
    const brokenBody = writeTempFile(t, "broken.json", "{");
    const validReqs = writeTempFile(t, "valid-reqs.json", JSON.stringify([{ url: S2_BATCH_URL, method: "POST", body: { ids: ["CorpusID:1"] } }]));
    const mixedReqs = writeTempFile(t, "mixed.json", JSON.stringify([{ url: OPENALEX_URL }, { url: S2_BATCH_URL }]));
    const getWithBody = writeTempFile(t, "get-body.json", JSON.stringify([{ method: "GET", url: S2_BATCH_URL, body: { ids: [] } }]));
    const brokenBatchBody = writeTempFile(t, "broken-body.json", JSON.stringify([{ method: "POST", url: S2_BATCH_URL, body: "{" }]));
    const deleteReq = writeTempFile(t, "del.json", JSON.stringify([{ method: "DELETE", url: OPENALEX_URL }]));
    const emptyReqs = writeTempFile(t, "empty.json", "[]");
    const brokenReqs = writeTempFile(t, "broken-reqs.json", "{");
    const objectReqs = writeTempFile(t, "obj-reqs.json", "{}");

    assert.doesNotThrow(() => parseCliArgs(["--provider", "semantic-scholar", "--url", S2_BATCH_URL, "--method", "POST", "--body-file", validBody, "--out", "out.json"]));
    assert.doesNotThrow(() => parseCliArgs(["--provider", "semantic-scholar", "--requests", validReqs, "--out", "out.json"]));

    for (const invalid of [
        ["--provider", "openalex", "--url", OPENALEX_URL],
        ["--provider", "openalex", "--out", "out.json"],
        ["--provider", "openalex", "--url", OPENALEX_URL, "--requests", validReqs, "--out", "out.json"],
        ["--provider", "semantic-scholar", "--requests", validReqs, "--method", "POST", "--out", "out.json"],
        ["--provider", "semantic-scholar", "--requests", validReqs, "--body-file", validBody, "--out", "out.json"],
        ["--provider", "openalex", "--url", OPENALEX_URL, "--out", "out.json", "extra"],
        ["--provider", "openalex", "--url", S2_BATCH_URL, "--out", "out.json"],
        ["--provider", "openalex", "--url", OPENALEX_URL, "--method", "DELETE", "--out", "out.json"],
        ["--provider", "semantic-scholar", "--url", S2_BATCH_URL, "--method", "GET", "--body-file", validBody, "--out", "out.json"],
        ["--provider", "semantic-scholar", "--url", S2_BATCH_URL, "--method", "POST", "--body-file", brokenBody, "--out", "out.json"],
        ["--provider", "openalex", "--requests", mixedReqs, "--out", "out.json"],
        ["--provider", "semantic-scholar", "--requests", getWithBody, "--out", "out.json"],
        ["--provider", "semantic-scholar", "--requests", brokenBatchBody, "--out", "out.json"],
        ["--provider", "openalex", "--requests", deleteReq, "--out", "out.json"],
        ["--provider", "openalex", "--requests", emptyReqs, "--out", "out.json"],
        ["--provider", "openalex", "--requests", brokenReqs, "--out", "out.json"],
        ["--provider", "openalex", "--requests", objectReqs, "--out", "out.json"],
    ]) {
        assert.throws(() => parseCliArgs(invalid), Error, invalid.join(" "));
    }
});

test("stdin から受け取った API キーの末尾改行を除去し空値・制御文字を拒否する", () => {
    assert.equal(parseSecret("abc-123\r\n"), "abc-123");
    assert.throws(() => parseSecret(""));
    assert.throws(() => parseSecret("\n"));
    assert.throws(() => parseSecret("line1\nline2"));
    assert.throws(() => parseSecret("abc\x00def"));
});

test("redactSecret は平文・URL エンコード済み・URLSearchParams 形式の複数出現をすべてマスクする", () => {
    const secret = "k/a+b=c !'(test)";
    const urlEncoded = encodeURIComponent(secret);
    const formEncoded = new URLSearchParams({ k: secret }).toString().slice(2);
    assert.notEqual(urlEncoded, formEncoded);
    const input = `raw=${secret} again=${secret} enc=${urlEncoded} form=${formEncoded}`;
    assert.equal(redactSecret(input, secret), "raw=[REDACTED] again=[REDACTED] enc=[REDACTED] form=[REDACTED]");
});

test("バッチ実行でメモリ上のキーを全件へ使い回し、リクエスト間待機・redirect 遮断・マスク・401/403 検知を守る", async () => {
    const secret = "s2-secret!token 99";
    const formEncoded = new URLSearchParams({ k: secret }).toString().slice(2);
    const events = [];
    const calls = [];
    const responses = [
        {
            status: 200,
            ok: true,
            headers: new Headers(),
            text: async () => JSON.stringify({ echoed: secret, encoded: formEncoded, title: "Paper A" }),
        },
        {
            status: 404,
            ok: false,
            headers: new Headers(),
            text: async () => `<error>missing for ${secret}</error>`,
        },
        {
            status: 302,
            ok: false,
            headers: new Headers({ location: `https://evil.example/?k=${encodeURIComponent(secret)}` }),
            text: async () => "",
        },
    ];

    const { payload, hasAuthFailure } = await executeRequests({
        provider: "semantic-scholar",
        mode: "batch",
        requests: [
            { id: "p1", method: "GET", url: S2_REC_URL },
            { id: "p2", method: "POST", url: S2_BATCH_URL, body: '{"ids":["DOI:10.1/x"]}' },
            { id: "p3", method: "GET", url: S2_REC_URL },
        ],
        secret,
        fetchImpl: async (url, init) => {
            events.push("fetch");
            calls.push({ url, init });
            return responses[calls.length - 1];
        },
        sleepImpl: async (ms) => {
            events.push(`sleep:${ms}`);
        },
    });

    assert.equal(hasAuthFailure, false);
    assert.deepEqual(events, ["fetch", "sleep:1100", "fetch", "sleep:1100", "fetch"]);
    assert.equal(calls[1].init.method, "POST");
    assert.equal(calls[1].init.body, '{"ids":["DOI:10.1/x"]}');
    for (const call of calls) {
        assert.equal(call.init.headers["x-api-key"], secret);
        assert.equal(call.init.redirect, "manual");
    }

    const serialized = JSON.stringify(payload);
    assert.equal(serialized.includes(secret), false);
    assert.equal(serialized.includes(formEncoded), false);
    assert.equal(serialized.includes(encodeURIComponent(secret)), false);
    assert.equal(payload.results[0].body.title, "Paper A");
    assert.equal(payload.results[1].status, 404);
    assert.match(payload.results[1].body, /^<error>missing for .+<\/error>$/);
    assert.equal(payload.results[2].status, 302);
    assert.match(payload.results[2].location, /^https:\/\/evil\.example\/\?k=.+$/);

    for (const [provider, url, expectedStatus] of [
        ["openalex", OPENALEX_URL, 401],
        ["ncbi", NCBI_URL, 403],
    ]) {
        const providerEvents = [];
        const providerCalls = [];
        const result = await executeRequests({
            provider,
            mode: "batch",
            requests: [
                { method: "GET", url },
                { method: "GET", url },
            ],
            secret,
            fetchImpl: async (reqUrl, init) => {
                providerEvents.push("fetch");
                providerCalls.push({ reqUrl, init });
                const status = providerCalls.length === 1 ? 200 : expectedStatus;
                return { status, ok: status === 200, headers: new Headers(), text: async () => '{"ok":true}' };
            },
            sleepImpl: async (ms) => {
                providerEvents.push(`sleep:${ms}`);
            },
        });
        assert.deepEqual(providerEvents, ["fetch", "sleep:120", "fetch"]);
        assert.equal(result.hasAuthFailure, true);
        for (const call of providerCalls) {
            assert.equal(new URL(call.reqUrl).searchParams.get("api_key"), secret);
            assert.equal(call.init.redirect, "manual");
        }
        for (const entry of result.payload.results) {
            assert.equal(entry.url, url);
        }
        assert.equal(JSON.stringify(result.payload).includes(secret), false);
    }
});

test("CLI 実行経路で --out 書出し・401/403 時の終了コード 1・例外時の stderr マスクを検証する", async (t) => {
    const dir = makeTempDir(t);
    const secret = "oa-secret!key 42";
    const formEncoded = new URLSearchParams({ k: secret }).toString().slice(2);

    const okOut = join(dir, "ok.json");
    let stderr = "";
    const okCode = await runCli({
        argv: ["--provider", "openalex", "--url", OPENALEX_URL, "--out", okOut],
        readStdinImpl: async () => `${secret}\n`,
        fetchImpl: async (url, init) => {
            assert.equal(new URL(url).searchParams.get("api_key"), secret);
            assert.equal(init.redirect, "manual");
            return { status: 200, ok: true, headers: new Headers(), text: async () => `{"id":"W1","echo":"${secret}"}` };
        },
        sleepImpl: async () => {},
        writeStderr: (msg) => { stderr += msg; },
    });
    assert.equal(okCode, 0);
    assert.equal(stderr, "");
    const okWritten = readFileSync(okOut, "utf8");
    assert.equal(okWritten.includes(secret), false);
    assert.equal(JSON.parse(okWritten).url, OPENALEX_URL);
    assert.equal(JSON.parse(okWritten).body.id, "W1");

    const batchReqs = join(dir, "batch.json");
    writeFileSync(batchReqs, JSON.stringify([
        { id: "b1", method: "GET", url: S2_REC_URL },
        { id: "b2", method: "POST", url: S2_BATCH_URL, body: { ids: ["CorpusID:1"] } },
    ]), "utf8");
    const batchOut = join(dir, "batch-out.json");
    let stdinReads = 0;
    let sleepCalls = 0;
    const sent = [];
    const batchCode = await runCli({
        argv: ["--provider", "semantic-scholar", "--requests", batchReqs, "--out", batchOut],
        readStdinImpl: async () => {
            stdinReads += 1;
            return secret;
        },
        fetchImpl: async (url, init) => {
            sent.push({ url, init });
            return { status: 200, ok: true, headers: new Headers(), text: async () => '{"ok":true}' };
        },
        sleepImpl: async () => { sleepCalls += 1; },
        writeStderr: () => {},
    });
    assert.equal(batchCode, 0);
    assert.equal(stdinReads, 1);
    assert.equal(sleepCalls, 1);
    assert.equal(sent[1].init.method, "POST");
    assert.equal(sent[1].init.body, '{"ids":["CorpusID:1"]}');
    const batchParsed = JSON.parse(readFileSync(batchOut, "utf8"));
    assert.equal(batchParsed.results.length, 2);
    assert.equal(batchParsed.results[1].id, "b2");

    const badBatch = join(dir, "bad-batch.json");
    writeFileSync(badBatch, JSON.stringify([{ url: OPENALEX_URL }, { url: S2_BATCH_URL }]), "utf8");
    let badFetchCount = 0;
    const badCode = await runCli({
        argv: ["--provider", "openalex", "--requests", badBatch, "--out", join(dir, "never.json")],
        readStdinImpl: async () => secret,
        fetchImpl: async () => { badFetchCount += 1; return { status: 200, ok: true, headers: new Headers(), text: async () => "{}" }; },
        sleepImpl: async () => {},
        writeStderr: () => {},
    });
    assert.equal(badCode, 1);
    assert.equal(badFetchCount, 0);

    const authOut = join(dir, "auth-fail.json");
    stderr = "";
    const authCode = await runCli({
        argv: ["--provider", "openalex", "--url", OPENALEX_URL, "--out", authOut],
        readStdinImpl: async () => secret,
        fetchImpl: async () => ({ status: 401, ok: false, headers: new Headers(), text: async () => '{"error":"invalid"}' }),
        sleepImpl: async () => {},
        writeStderr: (msg) => { stderr += msg; },
    });
    assert.equal(authCode, 1);
    assert.equal(JSON.parse(readFileSync(authOut, "utf8")).status, 401);
    assert.equal(stderr.includes(secret), false);

    const errOut = join(dir, "net-err.json");
    stderr = "";
    const errCode = await runCli({
        argv: ["--provider", "openalex", "--url", OPENALEX_URL, "--out", errOut],
        readStdinImpl: async () => secret,
        fetchImpl: async () => {
            throw new Error(`fetch failed for https://api.openalex.org/works?api_key=${formEncoded}`);
        },
        sleepImpl: async () => {},
        writeStderr: (msg) => { stderr += msg; },
    });
    assert.equal(errCode, 1);
    assert.equal(stderr.includes(secret), false);
    assert.equal(stderr.includes(formEncoded), false);
    assert.match(stderr, /fetch failed/);
});
