#!/usr/bin/env node
import { mkdirSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";

export const PROVIDERS = {
    openalex: {
        endpoints: [{ host: "api.openalex.org", pathPrefix: "/" }],
        auth: { type: "query", name: "api_key" },
        // OpenAlex のバースト制限を避けつつバッチ実行が過度に遅くならないよう、約 8 req/s 相当の余裕を持たせる。
        delayMs: 120,
    },
    "semantic-scholar": {
        endpoints: [
            { host: "api.semanticscholar.org", pathPrefix: "/graph/v1/" },
            { host: "api.semanticscholar.org", pathPrefix: "/recommendations/v1/" },
        ],
        auth: { type: "header", name: "x-api-key" },
        // Semantic Scholar の無料 API キーのレート制限（1 req/s）を超えないよう、1 秒に余裕を持たせる。
        delayMs: 1100,
    },
    ncbi: {
        endpoints: [{ host: "eutils.ncbi.nlm.nih.gov", pathPrefix: "/entrez/eutils/" }],
        auth: { type: "query", name: "api_key" },
        // NCBI E-utilities の API キー利用時のレート制限（10 req/s）を超えないよう、100 ms に余裕を持たせる。
        delayMs: 120,
    },
};

const ALLOWED_METHODS = new Set(["GET", "POST"]);
const USAGE = "Usage: literature-api.mjs --provider <openalex|semantic-scholar|ncbi> (--url <URL> [--method <GET|POST>] [--body-file <path>] | --requests <json-file>) --out <json-file>";

export function assertProvider(provider) {
    if (typeof provider !== "string" || !Object.hasOwn(PROVIDERS, provider)) {
        throw new Error(`Unknown --provider: ${JSON.stringify(provider)}. Use ${Object.keys(PROVIDERS).join(", ")}.\n${USAGE}`);
    }
    return PROVIDERS[provider];
}

export function assertAllowedUrl(provider, rawUrl) {
    const config = assertProvider(provider);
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
        && config.endpoints.some(({ host, pathPrefix }) => url.hostname === host && url.pathname.startsWith(pathPrefix));
    if (!allowed) {
        const list = config.endpoints.map(({ host, pathPrefix }) => `https://${host}${pathPrefix}`).join(", ");
        throw new Error(`URL is not allowed for provider ${provider}: ${rawUrl}. Allowed: ${list}`);
    }
    if (url.searchParams.has("api_key")) {
        throw new Error(`URL must not include api_key query parameter: ${rawUrl}`);
    }
    return url;
}

function normalizeRequest(provider, entry, index) {
    const prefix = index === undefined ? "" : `requests[${index}]: `;
    if (!entry || typeof entry !== "object" || Array.isArray(entry)) {
        throw new Error(`${prefix}Request entry must be a JSON object.`);
    }
    if (typeof entry.url !== "string" || entry.url.length === 0) {
        throw new Error(`${prefix}Request entry requires a non-empty string "url".`);
    }
    const method = (entry.method ?? "GET").toUpperCase();
    if (!ALLOWED_METHODS.has(method)) {
        throw new Error(`${prefix}Method is not allowed: ${method}. Use GET or POST.`);
    }
    const url = assertAllowedUrl(provider, entry.url);
    let body;
    if (entry.body !== undefined) {
        if (method !== "POST") {
            throw new Error(`${prefix}Request body is only allowed with POST.`);
        }
        body = typeof entry.body === "string" ? entry.body : JSON.stringify(entry.body);
        try {
            JSON.parse(body);
        } catch (error) {
            throw new Error(`${prefix}Request body is not valid JSON: ${error.message}`);
        }
    }
    if (entry.id !== undefined && typeof entry.id !== "string") {
        throw new Error(`${prefix}"id" must be a string when specified.`);
    }
    return {
        ...(entry.id !== undefined ? { id: entry.id } : {}),
        method,
        url: url.href,
        body,
    };
}

export function parseCliArgs(argv) {
    let parsed;
    try {
        parsed = parseArgs({
            args: argv,
            allowPositionals: true,
            options: {
                provider: { type: "string" },
                url: { type: "string" },
                method: { type: "string" },
                "body-file": { type: "string" },
                requests: { type: "string" },
                out: { type: "string" },
            },
        });
    } catch (error) {
        throw new Error(`${error.message}\n${USAGE}`);
    }

    const { positionals, values } = parsed;
    if (positionals.length > 0) {
        throw new Error(`Unexpected positional arguments: ${positionals.join(" ")}\n${USAGE}`);
    }
    assertProvider(values.provider);
    if (!values.out) {
        throw new Error(`--out is required.\n${USAGE}`);
    }
    const hasUrl = values.url !== undefined;
    const hasRequests = values.requests !== undefined;
    if (hasUrl === hasRequests) {
        throw new Error(`Specify exactly one of --url or --requests.\n${USAGE}`);
    }

    if (hasUrl) {
        const body = values["body-file"] !== undefined ? readFileSync(values["body-file"], "utf8") : undefined;
        const request = normalizeRequest(values.provider, {
            url: values.url,
            method: values.method,
            body,
        });
        return {
            provider: values.provider,
            mode: "single",
            requests: [request],
            out: values.out,
        };
    }

    if (values.method !== undefined || values["body-file"] !== undefined) {
        throw new Error(`--method and --body-file cannot be used with --requests.\n${USAGE}`);
    }
    let rawRequests;
    try {
        rawRequests = JSON.parse(readFileSync(values.requests, "utf8"));
    } catch (error) {
        throw new Error(`Failed to parse --requests JSON: ${error.message}`);
    }
    if (!Array.isArray(rawRequests) || rawRequests.length === 0) {
        throw new Error("--requests must contain a non-empty JSON array.");
    }
    const requests = rawRequests.map((entry, index) => normalizeRequest(values.provider, entry, index));
    return {
        provider: values.provider,
        mode: "batch",
        requests,
        out: values.out,
    };
}

export function parseSecret(raw) {
    const secret = String(raw ?? "").replace(/[\r\n]+$/, "");
    if (secret.length === 0) {
        throw new Error("API key was not provided on stdin.");
    }
    if (/[\x00-\x1f\x7f]/.test(secret)) {
        throw new Error("API key contains invalid control or newline characters.");
    }
    return secret;
}

export function redactSecret(text, secret) {
    if (!secret || typeof text !== "string") {
        return text;
    }
    const variants = new Set([
        secret,
        encodeURIComponent(secret),
        // URL.searchParams は application/x-www-form-urlencoded 形式で符号化するため、空白（+ と %20）や !'()~ の符号化結果が encodeURIComponent と異なる。
        new URLSearchParams({ k: secret }).toString().slice(2),
    ]);
    let result = text;
    for (const variant of variants) {
        if (variant.length > 0) {
            result = result.split(variant).join("[REDACTED]");
        }
    }
    return result;
}

export function buildFetchRequest(provider, request, secret) {
    const config = assertProvider(provider);
    const targetUrl = assertAllowedUrl(provider, request.url);
    const headers = {};
    if (request.body !== undefined) {
        headers["Content-Type"] = "application/json";
    }
    if (config.auth.type === "query") {
        targetUrl.searchParams.set(config.auth.name, secret);
    } else if (config.auth.type === "header") {
        headers[config.auth.name] = secret;
    }
    return {
        url: targetUrl.href,
        init: {
            method: request.method,
            headers,
            ...(request.body !== undefined ? { body: request.body } : {}),
            // Fetch の自動追従では許可外の転送先へリクエストや x-api-key などのカスタムヘッダーが転送されるため、自動追従を無効にする。
            redirect: "manual",
        },
    };
}

function parseResponseBody(text) {
    try {
        return JSON.parse(text);
    } catch {
        return text;
    }
}

function sleep(ms) {
    return new Promise((resolve) => setTimeout(resolve, ms));
}

export async function executeRequests({
    provider,
    mode,
    requests,
    secret,
    fetchImpl = fetch,
    sleepImpl = sleep,
}) {
    const config = assertProvider(provider);
    const results = [];
    let hasAuthFailure = false;

    for (let index = 0; index < requests.length; index += 1) {
        if (index > 0 && config.delayMs > 0) {
            await sleepImpl(config.delayMs);
        }
        const request = requests[index];
        const { url, init } = buildFetchRequest(provider, request, secret);
        const response = await fetchImpl(url, init);
        const text = redactSecret(await response.text(), secret);
        const locationHeader = response.headers?.get?.("location");
        const entry = {
            ...(request.id !== undefined ? { id: request.id } : {}),
            url: request.url,
            status: response.status,
            ok: response.ok,
            ...(locationHeader ? { location: redactSecret(locationHeader, secret) } : {}),
            body: parseResponseBody(text),
        };
        if (response.status === 401 || response.status === 403) {
            hasAuthFailure = true;
        }
        results.push(entry);
    }

    return {
        payload: mode === "single" ? results[0] : { results },
        hasAuthFailure,
    };
}

async function readStdin() {
    const chunks = [];
    for await (const chunk of process.stdin) {
        chunks.push(typeof chunk === "string" ? Buffer.from(chunk, "utf8") : chunk);
    }
    return Buffer.concat(chunks).toString("utf8");
}

export async function runCli({
    argv,
    readStdinImpl = readStdin,
    fetchImpl = fetch,
    sleepImpl = sleep,
    writeStderr = (message) => process.stderr.write(message),
}) {
    let secret = "";
    try {
        const cli = parseCliArgs(argv);
        secret = parseSecret(await readStdinImpl());
        const { payload, hasAuthFailure } = await executeRequests({
            provider: cli.provider,
            mode: cli.mode,
            requests: cli.requests,
            secret,
            fetchImpl,
            sleepImpl,
        });
        mkdirSync(dirname(cli.out), { recursive: true });
        writeFileSync(cli.out, `${JSON.stringify(payload, null, 2)}\n`, "utf8");
        if (hasAuthFailure) {
            writeStderr("Authentication failed (HTTP 401/403). Inspect the output file for details.\n");
            return 1;
        }
        return 0;
    } catch (error) {
        writeStderr(`${redactSecret(error.message, secret)}\n`);
        return 1;
    }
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
    const exitCode = await runCli({ argv: process.argv.slice(2) });
    if (exitCode !== 0) {
        process.exit(exitCode);
    }
}
