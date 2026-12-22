#!/usr/bin/env node
import { execFileSync } from "node:child_process";
import { readFileSync, realpathSync } from "node:fs";
import { basename } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";

// Search Console API は、URL 検査を searchconsole.googleapis.com で、検索パフォーマンス、サイト、
// サイトマップを旧 Webmaster Tools API 由来の www.googleapis.com/webmasters/ で提供する。
// www.googleapis.com は他の Google API もホストするため、/webmasters/ 配下に限定する。
// notebook.googleapis.com は MCP サーバー（/mcp）もホストするため、REST API のパスに限定する。
const ALLOWED_ENDPOINTS = [
    { host: "analyticsdata.googleapis.com", pathPrefix: "/" },
    { host: "analyticsadmin.googleapis.com", pathPrefix: "/" },
    { host: "searchconsole.googleapis.com", pathPrefix: "/" },
    { host: "www.googleapis.com", pathPrefix: "/webmasters/" },
    { host: "notebook.googleapis.com", pathPrefix: "/v1/notebooks" },
    { host: "notebook.googleapis.com", pathPrefix: "/upload/v1/notebooks" },
];

const EXPECTED_SCOPES = [
    "https://www.googleapis.com/auth/cloud-platform",
    "https://www.googleapis.com/auth/analytics.readonly",
    "https://www.googleapis.com/auth/webmasters.readonly",
    "https://www.googleapis.com/auth/notebook",
];

const USAGE = "Usage: google-api.mjs <METHOD> <URL> [--body <json> | --body-file <path> | --upload-file <path> --content-type <type>]";

// Gemini Notebook API の単純アップロード（uploadType=media）では、ソース名が Untitled.<拡張子> になる。
// 1 回のリクエストで表示名を設定するには、multipart/related で JSON のメタデータとファイルを送る必要がある。
// FormData が生成するのは multipart/form-data であり、この形式には使えない。
// https://developers.google.com/notebook/docs/sources
function createNotebookUploadBody(path, mediaType) {
    const boundary = `google-api-${crypto.randomUUID()}`;
    const metadata = JSON.stringify({ source: { displayName: basename(path) } });
    return {
        headers: { "Content-Type": `multipart/related; boundary=${boundary}` },
        body: Buffer.concat([
            Buffer.from(`--${boundary}\r\nContent-Type: application/json; charset=UTF-8\r\n\r\n${metadata}\r\n`
                + `--${boundary}\r\nContent-Type: ${mediaType}\r\n\r\n`),
            readFileSync(path),
            Buffer.from(`\r\n--${boundary}--\r\n`),
        ]),
    };
}

export function createRequest(argv) {
    let parsed;
    try {
        parsed = parseArgs({
            args: argv,
            allowPositionals: true,
            options: {
                body: { type: "string" },
                "body-file": { type: "string" },
                "upload-file": { type: "string" },
                "content-type": { type: "string" },
            },
        });
    } catch (error) {
        throw new Error(`${error.message}\n${USAGE}`);
    }

    const { positionals, values } = parsed;
    if (positionals.length !== 2) {
        throw new Error(USAGE);
    }
    if (["body", "body-file", "upload-file"].filter((name) => values[name] !== undefined).length > 1) {
        throw new Error(`Only one of --body, --body-file, and --upload-file can be given.\n${USAGE}`);
    }
    if ((values["upload-file"] === undefined) !== (values["content-type"] === undefined)) {
        throw new Error(`--upload-file and --content-type must be given together.\n${USAGE}`);
    }

    const [rawMethod, rawUrl] = positionals;
    const method = rawMethod.toUpperCase();
    const url = assertAllowedUrl(rawUrl);
    if (values["upload-file"] !== undefined) {
        url.searchParams.set("uploadType", "multipart");
        return { method, url, ...createNotebookUploadBody(values["upload-file"], values["content-type"]) };
    }

    const body = values["body-file"] !== undefined ? readFileSync(values["body-file"], "utf8") : values.body;
    if (body !== undefined) {
        try {
            JSON.parse(body);
        } catch (error) {
            throw new Error(`Request body is not valid JSON: ${error.message}`);
        }
    }
    return { method, url, headers: body === undefined ? {} : { "Content-Type": "application/json" }, body };
}

export function assertAllowedUrl(rawUrl) {
    let url;
    try {
        url = new URL(rawUrl);
    } catch {
        throw new Error(`Invalid URL: ${rawUrl}`);
    }

    const allowed = url.protocol === "https:"
        && url.username === ""
        && url.password === ""
        && url.port === ""
        && ALLOWED_ENDPOINTS.some(({ host, pathPrefix }) => url.hostname === host && url.pathname.startsWith(pathPrefix));
    if (!allowed) {
        const list = ALLOWED_ENDPOINTS.map(({ host, pathPrefix }) => `https://${host}${pathPrefix}`).join(", ");
        throw new Error(`URL is not allowed: ${rawUrl}. Allowed: ${list}`);
    }
    return url;
}

function getAccessToken() {
    try {
        return execFileSync("gcloud", ["auth", "application-default", "print-access-token"], {
            encoding: "utf8",
            stdio: ["ignore", "pipe", "pipe"],
        }).trim();
    } catch (error) {
        const detail = error.stderr ? String(error.stderr).trim() : error.message;
        throw new Error(`Failed to get an access token from Application Default Credentials.\n${detail}`);
    }
}

async function assertExpectedScopes(token) {
    const response = await fetch("https://oauth2.googleapis.com/tokeninfo", {
        method: "POST",
        body: new URLSearchParams({ access_token: token }),
    });
    if (!response.ok) {
        throw new Error(`Failed to verify the scopes of Application Default Credentials: HTTP ${response.status}`);
    }

    const { scope = "" } = await response.json();
    const granted = new Set(scope.split(" ").filter(Boolean));
    const missing = EXPECTED_SCOPES.filter((expected) => !granted.has(expected));
    const unexpected = [...granted].filter((actual) => !EXPECTED_SCOPES.includes(actual));
    if (missing.length > 0 || unexpected.length > 0) {
        throw new Error([
            "The scopes of Application Default Credentials do not match the scopes this skill requires.",
            `Missing: ${missing.join(" ") || "(none)"}`,
            `Unexpected: ${unexpected.join(" ") || "(none)"}`,
            "Recreate Application Default Credentials with the login command in references/setup.md of google-web-analytics.",
        ].join("\n"));
    }
}

function formatJson(text) {
    try {
        return JSON.stringify(JSON.parse(text), null, 2);
    } catch {
        return text;
    }
}

async function main() {
    const { method, url, headers, body } = createRequest(process.argv.slice(2));
    const token = getAccessToken();
    await assertExpectedScopes(token);

    const response = await fetch(url, { method, headers: { ...headers, Authorization: `Bearer ${token}` }, body });
    const text = formatJson(await response.text());
    if (!response.ok) {
        process.stderr.write(`HTTP ${response.status}\n${text}\n`);
        process.exit(1);
    }
    process.stdout.write(`${text}\n`);
}

function isDirectRun() {
    if (!process.argv[1]) {
        return false;
    }
    try {
        return realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url));
    } catch {
        return false;
    }
}

if (isDirectRun()) {
    main().catch((error) => {
        process.stderr.write(`${error.message}\n`);
        process.exit(1);
    });
}
