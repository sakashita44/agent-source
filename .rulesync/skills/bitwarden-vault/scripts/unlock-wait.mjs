const POLL_INTERVAL_MS = 2000;
// PC のスリープからの復帰直後などは、期限を過ぎても仲介プロセスの終了処理が済んでいないことがあるため、猶予を設ける。
const DEADLINE_GRACE_MS = 60 * 1000;
const MAX_WAIT_MINUTES = 12 * 60;

export class WindowClosedError extends Error {}
export class UnlockExpiredError extends Error {}

export function waitTimeoutMs(value) {
    if (value === undefined) {
        return Infinity;
    }
    const minutes = Number(value);
    if (!Number.isInteger(minutes) || minutes < 1 || minutes > MAX_WAIT_MINUTES) {
        throw new Error(`--timeout must be an integer from 1 to ${MAX_WAIT_MINUTES} (minutes).`);
    }
    return minutes * 60 * 1000;
}

function windowClosedError() {
    return new WindowClosedError("The bitwarden-vault window closed before the vault was unlocked. Ask the user what the window showed, then run start again.");
}

function unlockExpiredError() {
    return new UnlockExpiredError("The bitwarden-vault broker exited because the master password was not entered before its idle timeout. Ask the user whether to continue, then run start again.");
}

export async function waitForUnlock({
    timeoutMs,
    readUnlockState,
    isRunning,
    lastSeen = null,
    launchGraceMs = 0,
    now = Date.now,
    sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
}) {
    const startedAt = now();
    let seen = lastSeen;
    while (true) {
        const state = readUnlockState();
        if (state?.expired) {
            if (state.pid === seen?.pid) {
                throw unlockExpiredError();
            }
        } else if (state) {
            seen = state;
            if (state.ready) {
                if (await isRunning()) {
                    return true;
                }
                throw windowClosedError();
            }
            if (now() >= state.unlockBy + DEADLINE_GRACE_MS) {
                throw unlockExpiredError();
            }
        }
        if ((!state || state.expired) && (seen || now() - startedAt >= launchGraceMs)) {
            throw windowClosedError();
        }
        const remaining = timeoutMs - (now() - startedAt);
        if (remaining <= 0) {
            return false;
        }
        await sleep(Math.min(POLL_INTERVAL_MS, remaining));
    }
}
