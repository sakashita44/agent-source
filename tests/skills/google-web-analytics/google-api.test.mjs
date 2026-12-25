import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { assertAllowedUrl, createRequest } from "../../../.rulesync/skills/google-web-analytics/scripts/google-api.mjs";

const REPORT_URL = "https://analyticsdata.googleapis.com/v1beta/properties/123:runReport";
const UPLOAD_URL = "https://notebook.googleapis.com/upload/v1/notebooks/abc/sources:upload";

function writeTempFile(t, name, content) {
    const directory = mkdtempSync(join(tmpdir(), "google-api-test-"));
    t.after(() => rmSync(directory, { recursive: true }));
    const path = join(directory, name);
    writeFileSync(path, content);
    return path;
}

// https://developers.google.com/analytics/devguides/reporting/data/v1/rest
// https://developers.google.com/analytics/devguides/config/admin/v1/rest
// https://developers.google.com/webmaster-tools/v1/api_reference_index
// https://notebook.googleapis.com/$discovery/rest?version=v1
test("GA4、Search Console、Gemini Notebook の API の URL を許可する", () => {
    for (const url of [
        "https://analyticsdata.googleapis.com/v1beta/properties/123:runReport",
        "https://analyticsadmin.googleapis.com/v1beta/accountSummaries",
        "https://searchconsole.googleapis.com/v1/urlInspection/index:inspect",
        "https://www.googleapis.com/webmasters/v3/sites",
        "https://notebook.googleapis.com/v1/notebooks",
        "https://notebook.googleapis.com/v1/notebooks?pageSize=100",
        "https://notebook.googleapis.com/v1/notebooks/abc/sources?pageSize=100",
        "https://notebook.googleapis.com/upload/v1/notebooks/abc/sources:upload",
    ]) {
        assert.equal(assertAllowedUrl(url).href, url);
    }
});

test("許可リスト外の URL を拒否する", () => {
    for (const url of [
        "http://analyticsdata.googleapis.com/v1beta/properties/123:runReport",
        "https://storage.googleapis.com/b/o",
        "https://analyticsdata.googleapis.com.example.com/v1beta",
        "https://www.googleapis.com/drive/v3/files",
        "https://www.googleapis.com/webmasters/../drive/v3/files",
        "https://www.googleapis.com/webmasters/%2e%2e/drive/v3/files",
        "https://notebook.googleapis.com/mcp",
        "https://notebook.googleapis.com/v1/notebooks/../../mcp",
        "https://notebook.googleapis.com.example.com/v1/notebooks",
        "https://user@analyticsdata.googleapis.com/v1beta",
        "https://:password@analyticsdata.googleapis.com/v1beta",
        "https://analyticsdata.googleapis.com:8443/v1beta",
        "not a url",
    ]) {
        assert.throws(() => assertAllowedUrl(url), Error, url);
    }
});

test("JSON の本文を application/json としてそのまま送る", (t) => {
    const json = '{"dimensions":[{"name":"日付"}]}';
    for (const bodyArguments of [["--body", json], ["--body-file", writeTempFile(t, "body.json", json)]]) {
        const { method, url, headers, body } = createRequest(["post", REPORT_URL, ...bodyArguments]);
        assert.equal(method, "POST");
        assert.equal(url.href, REPORT_URL);
        assert.equal(body, json);
        assert.deepEqual(headers, { "Content-Type": "application/json" });
    }
});

test("本文を指定しないリクエストには本文も Content-Type も付けない", () => {
    const { headers, body } = createRequest(["GET", REPORT_URL]);
    assert.equal(body, undefined);
    assert.deepEqual(headers, {});
});

test("JSON として不正な本文を拒否する", (t) => {
    for (const bodyArguments of [["--body", "{"], ["--body-file", writeTempFile(t, "body.json", "{")]]) {
        assert.throws(() => createRequest(["POST", REPORT_URL, ...bodyArguments]), Error, bodyArguments[0]);
    }
});

// https://developers.google.com/notebook/docs/sources
// https://www.rfc-editor.org/rfc/rfc2387
test("ファイルの内容を変えずに、ファイル名と指定した形式を付けて送る", (t) => {
    const content = Buffer.from([0x25, 0x50, 0x44, 0x46, 0x00, 0xff, 0xfe, 0x80, 0x0d, 0x0a, 0x0a, 0x0d]);
    const path = writeTempFile(t, "資料 1.pdf", content);
    const { method, url, headers, body } = createRequest(
        ["POST", UPLOAD_URL, "--upload-file", path, "--content-type", "application/pdf"],
    );

    assert.equal(method, "POST");
    assert.equal(url.href, `${UPLOAD_URL}?uploadType=multipart`);
    const [, boundary] = headers["Content-Type"].match(/^multipart\/related; boundary=(\S+)$/);
    assert.ok(Buffer.isBuffer(body));
    const parts = `\r\n${body.toString("latin1")}`.split(`\r\n--${boundary}`);
    assert.equal(parts.length, 4);
    assert.equal(parts[0], "");
    assert.equal(parts[3], "--\r\n");

    const [metadata, media] = parts.slice(1, 3).map((part) => {
        const headerEnd = part.indexOf("\r\n\r\n");
        return { headers: part.slice(0, headerEnd), content: Buffer.from(part.slice(headerEnd + 4), "latin1") };
    });
    assert.match(metadata.headers, /^\r\nContent-Type: application\/json(; charset=utf-8)?$/i);
    assert.deepEqual(JSON.parse(metadata.content.toString("utf8")), { source: { displayName: "資料 1.pdf" } });
    assert.match(media.headers, /^\r\nContent-Type: application\/pdf$/i);
    assert.deepEqual(media.content, content);
});

test("本文とファイル送信の指定が不足または競合するリクエストを拒否する", (t) => {
    const path = writeTempFile(t, "note.txt", "{}");
    const upload = ["--upload-file", path, "--content-type", "text/plain"];
    assert.doesNotThrow(() => createRequest(["POST", UPLOAD_URL, ...upload]));
    for (const invalid of [
        ["--upload-file", path],
        ["--body", "{}", "--content-type", "text/plain"],
        ["--body", "{}", "--body-file", path],
        [...upload, "--body", "{}"],
        [...upload, "--body-file", path],
    ]) {
        assert.throws(() => createRequest(["POST", UPLOAD_URL, ...invalid]), Error, invalid.join(" "));
    }
});

test("本文やファイルの有無にかかわらず許可リスト外の URL を拒否する", (t) => {
    const path = writeTempFile(t, "note.txt", "{}");
    for (const [method, ...options] of [
        ["GET"],
        ["POST", "--body", "{}"],
        ["POST", "--body-file", path],
        ["POST", "--upload-file", path, "--content-type", "text/plain"],
    ]) {
        assert.doesNotThrow(() => createRequest([method, UPLOAD_URL, ...options]));
        assert.throws(() => createRequest([method, "https://notebook.googleapis.com/mcp", ...options]), Error, options[0]);
    }
});
