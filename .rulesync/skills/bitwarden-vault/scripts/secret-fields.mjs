import { LINK_TARGETS, applyEdit, linkTargetName } from "./vault-core.mjs";

// Bitwarden のカスタムフィールドの種別（FieldType）を表す数値。
const TEXT = 0;
const HIDDEN = 1;
const BOOLEAN = 2;
const LINKED = 3;
const FIELD_TYPE_IDS = { text: TEXT, hidden: HIDDEN, boolean: BOOLEAN, linked: LINKED };
const FIELD_TYPE_LABELS = { [TEXT]: "テキスト", [HIDDEN]: "隠し", [BOOLEAN]: "真偽値", [LINKED]: "リンク" };
const FIELD_KEYS = ["name", "type", "value", "linkedTo"];
// Bitwarden のログイン項目（CipherType.Login）を表す数値。
const LOGIN_TYPE = 1;
const LOGIN_TARGETS = { password: "パスワード", totp: "TOTP" };

function nonEmpty(value) {
    return typeof value === "string" && value.length > 0;
}

function linkTargetId(item, linkedTo) {
    const targets = LINK_TARGETS[item.type];
    if (!targets) {
        throw new Error(`Item ${JSON.stringify(item.name)} has no properties that a linked field can point to.`);
    }
    if (typeof linkedTo !== "string" || !Object.hasOwn(targets, linkedTo)) {
        throw new Error(`Unknown linkedTo: ${JSON.stringify(linkedTo)}. Use ${Object.keys(targets).join(", ")}.`);
    }
    return targets[linkedTo];
}

function assertFieldName(name) {
    if (typeof name !== "string" || name.trim().length === 0) {
        throw new Error("Each custom field needs a non-empty name.");
    }
    return name;
}

function parseFieldSpec(entry) {
    if (entry === null || typeof entry !== "object" || Array.isArray(entry)) {
        throw new Error("Each --set-fields entry must be an object with name and type.");
    }
    const name = assertFieldName(entry.name);
    const label = JSON.stringify(name);
    if (/[\p{Cc}\p{Cf}]/u.test(name)) {
        throw new Error("A custom field name must not contain control or format characters.");
    }
    const unknown = Object.keys(entry).filter((key) => !FIELD_KEYS.includes(key));
    if (unknown.length > 0) {
        throw new Error(`Unknown key in field ${label}: ${unknown.join(", ")}. Use ${FIELD_KEYS.join(", ")}.`);
    }
    if (typeof entry.type !== "string" || !Object.hasOwn(FIELD_TYPE_IDS, entry.type)) {
        throw new Error(`Unknown type for field ${label}. Use ${Object.keys(FIELD_TYPE_IDS).join(", ")}.`);
    }
    const { type, value, linkedTo } = entry;
    if (type === "hidden" && value !== undefined) {
        throw new Error(`Field ${label} is hidden, so its value cannot be given in the request. Use --prompt so that the user types it in the bitwarden-vault window.`);
    }
    if (type === "text" && !nonEmpty(value)) {
        throw new Error(`The value of text field ${label} must be a non-empty string. Use --clear to empty a field.`);
    }
    if (type === "boolean" && typeof value !== "boolean") {
        throw new Error(`The value of boolean field ${label} must be true or false.`);
    }
    if (type === "linked" && value !== undefined) {
        throw new Error(`Linked field ${label} takes linkedTo, not value.`);
    }
    if (type === "linked" ? linkedTo === undefined : linkedTo !== undefined) {
        throw new Error(`linkedTo is required for linked fields and not allowed for other types: ${label}.`);
    }
    return { name, type: FIELD_TYPE_IDS[type], value, linkedTo };
}

function parseFieldSpecs(json) {
    let entries;
    try {
        entries = JSON.parse(json);
    } catch {
        throw new Error("--set-fields must be a JSON array such as [{\"name\":\"Branch\",\"type\":\"text\",\"value\":\"001\"}].");
    }
    if (!Array.isArray(entries) || entries.length === 0) {
        throw new Error("--set-fields must be a non-empty JSON array.");
    }
    return entries.map(parseFieldSpec);
}

function parseTarget(target) {
    if (Object.hasOwn(LOGIN_TARGETS, target)) {
        return { key: target };
    }
    if (typeof target === "string" && target.startsWith("field:")) {
        const field = assertFieldName(target.slice("field:".length));
        return { key: target, field };
    }
    throw new Error(`Unknown target: ${JSON.stringify(target)}. Use ${Object.keys(LOGIN_TARGETS).join(", ")}, or field:<name>.`);
}

export function parseSecretChanges({ setFields, removeFields = [], prompts = [], clears = [] } = {}) {
    const sets = setFields === undefined ? [] : parseFieldSpecs(setFields);
    const removes = removeFields.map(assertFieldName);
    const promptTargets = prompts.map(parseTarget);
    const clearTargets = clears.map(parseTarget);
    const fieldKey = (name) => `field:${name}`;
    const prompted = promptTargets.map(({ key }) => key);
    const settled = [...removes.map(fieldKey), ...clearTargets.map(({ key }) => key)];
    const setKeys = sets.map(({ name }) => fieldKey(name));
    const typedIn = new Set(sets.filter(({ type }) => type === HIDDEN).map(({ name }) => fieldKey(name)));
    const repeated = (keys) => keys.filter((key, index) => keys.indexOf(key) !== index);
    const conflict = [
        ...repeated([...setKeys, ...settled]),
        ...repeated([...prompted, ...settled, ...setKeys.filter((key) => !typedIn.has(key))]),
    ];
    if (conflict.length > 0) {
        throw new Error(`Give only one change for each target: ${[...new Set(conflict)].map((key) => JSON.stringify(key)).join(", ")}.`);
    }
    return { sets, removes, prompts: promptTargets, clears: clearTargets };
}

export function hasSecretChanges({ sets, removes, prompts, clears }) {
    return sets.length + removes.length + prompts.length + clears.length > 0;
}

function findField(item, name, { required = true } = {}) {
    const matches = (item.fields ?? []).filter((field) => field.name === name);
    if (matches.length > 1) {
        throw new Error(`${matches.length} custom fields in ${JSON.stringify(item.name)} are named ${JSON.stringify(name)}. Rename them in Bitwarden so that the name is unique.`);
    }
    if (matches.length === 0 && required) {
        throw new Error(`Item ${JSON.stringify(item.name)} has no custom field named ${JSON.stringify(name)}.`);
    }
    return matches[0];
}

function assertLogin(item, target) {
    if (item.type !== LOGIN_TYPE) {
        throw new Error(`Item ${JSON.stringify(item.name)} is not a login item, so it has no ${target}.`);
    }
}

function targetSlot(item, { key, field: name }) {
    if (name === undefined) {
        assertLogin(item, key);
        return { owner: item.login, property: key };
    }
    return { owner: findField(item, name), property: "value" };
}

function clearTarget(item, target) {
    const { owner, property } = targetSlot(item, target);
    if (target.field !== undefined && owner.type !== TEXT && owner.type !== HIDDEN) {
        throw new Error(`Only text and hidden fields can be cleared: ${JSON.stringify(target.field)}.`);
    }
    owner[property] = null;
}

function enterTarget(item, target, inputs) {
    const { owner, property } = targetSlot(item, target);
    if (target.field !== undefined && owner.type !== HIDDEN) {
        throw new Error(`Only hidden fields can be used with --prompt: ${JSON.stringify(target.field)}.`);
    }
    if (inputs === undefined) {
        return;
    }
    const value = inputs.get(target.key);
    if (!nonEmpty(value)) {
        throw new Error(`No value was entered for ${JSON.stringify(target.key)}.`);
    }
    owner[property] = value;
}

function setField(item, { name, type, value, linkedTo }, prompted) {
    const existing = findField(item, name, { required: false });
    if (existing && existing.type !== type) {
        throw new Error(`The type of custom field ${JSON.stringify(name)} cannot be changed. Remove the field and add it in a separate request.`);
    }
    if (existing && type === HIDDEN && !prompted) {
        throw new Error(`Nothing to change in hidden field ${JSON.stringify(name)}. Use --prompt so that the user types a new value.`);
    }
    const field = existing ?? { name, value: null, type, linkedId: null };
    if (type === LINKED) {
        field.linkedId = linkTargetId(item, linkedTo);
    } else if (value !== undefined) {
        // Bitwarden の項目 JSON では、真偽値フィールドの value も文字列（"true" / "false"）として保持される。
        field.value = String(value);
    }
    if (!existing) {
        item.fields.push(field);
    }
}

export function applySecretChanges(item, { sets, removes, prompts, clears }, inputs) {
    const edited = structuredClone(item);
    edited.fields ??= [];
    const prompted = new Set(prompts.map(({ key }) => key));
    for (const spec of sets) {
        setField(edited, spec, prompted.has(`field:${spec.name}`));
    }
    for (const target of clears) {
        clearTarget(edited, target);
    }
    for (const target of prompts) {
        enterTarget(edited, target, inputs);
    }
    for (const name of removes) {
        const field = findField(edited, name);
        edited.fields = edited.fields.filter((other) => other !== field);
    }
    return edited;
}

export function editItem(item, basicChanges, secretChanges, inputs) {
    const basic = Object.values(basicChanges).some((change) => change !== undefined);
    const edited = basic || !hasSecretChanges(secretChanges) ? applyEdit(item, basicChanges) : item;
    return hasSecretChanges(secretChanges) ? applySecretChanges(edited, secretChanges, inputs) : edited;
}

export function targetLabel({ key, field }) {
    return field === undefined ? LOGIN_TARGETS[key] : `フィールド ${field}`;
}

function describeField(item, field) {
    if (!field) {
        return "(なし)";
    }
    const type = FIELD_TYPE_LABELS[field.type] ?? "不明";
    if (field.type === LINKED) {
        return `${type}: ${linkTargetName(item.type, field.linkedId)} を参照`;
    }
    if (!nonEmpty(field.value)) {
        return `${type}: (値なし)`;
    }
    return field.type === TEXT || field.type === BOOLEAN ? `${type}: ${field.value}` : `${type}: (設定済み、値は非表示)`;
}

function describeTarget(item, { key, field }) {
    return field === undefined
        ? nonEmpty(item.login?.[key]) ? "(設定済み、値は非表示)" : "(なし)"
        : describeField(item, findField(item, field, { required: false }));
}

export function describeSecretChanges(item, changes) {
    const preview = applySecretChanges(item, changes);
    const prompted = new Set(changes.prompts.map(({ key }) => key));
    const targets = [
        ...changes.sets.map(({ name }) => ({ key: `field:${name}`, field: name })),
        ...changes.removes.map((name) => ({ key: `field:${name}`, field: name })),
        ...changes.clears,
        ...changes.prompts,
    ];
    const unique = targets.filter(({ key }, index) => targets.findIndex((other) => other.key === key) === index);
    return unique.map((target) => ({
        label: targetLabel(target),
        before: describeTarget(item, target),
        after: prompted.has(target.key) ? "承認後に、このウィンドウで入力する値" : describeTarget(preview, target),
    }));
}
