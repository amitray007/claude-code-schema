import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import test from "node:test";
import { Ajv } from "ajv";
import { repositoryRoot } from "../src/config.js";

// Import the same experiment modules used by the production generation engine.
const moduleUrl = (name: string) =>
  pathToFileURL(
    resolve(repositoryRoot, "experiments/version-4/lib", `${name}.mjs`),
  ).href;
const { referenceSections, markdownTables } = await import(
  moduleUrl("markdown")
);
const { settingRecord, schemaForRecord, schemaFromDocumentedType } =
  await import(moduleUrl("settings"));

const source = { id: "settingsDocsExpanded", sha256: "fixture-digest" };
const reference = `## All settings

### \`keybindingFlavor\`

<Warning>
  Deprecated since v2.1.261 and has no effect. Claude Code still accepts
  \`keybindingFlavor\`, so a settings file that sets it stays valid.
</Warning>

* **Scope**: [\`Any file\`](#scopes)
* **Type**: string, \`"classic"\` or \`"readline"\`
* **Default**: unset

### \`prefersReducedMotion\`

* **Scope**: [\`Any file\`](#scopes)
* **Type**: Boolean
* **Default**: \`false\`

\`\`\`json settings.json
{ "prefersReducedMotion": true }
\`\`\`
`;

test("deprecated settings without examples retain documented type and values", () => {
  const [section] = referenceSections(reference, "## All settings");
  const record = settingRecord(section, source, "2.1.261");
  assert.equal(record.example.parsed, false);
  const schema = schemaForRecord(record);
  assert.equal(schema.type, "string");
  assert.deepEqual(schema.enum, ["classic", "readline"]);
  assert.equal(schema["x-type-status"], "independently-derived");
  assert.deepEqual(schema["x-provenance"].evidence, [
    {
      source: source.id,
      sourceSha256: source.sha256,
      heading: "keybindingFlavor",
      fact: "existence-and-type",
      method: "official-key-entry",
    },
  ]);
  assert.equal("examples" in schema, false);
  const validate = new Ajv({ strict: false }).compile(schema);
  for (const valid of ["classic", "readline"])
    assert.equal(validate(valid), true);
  for (const invalid of [true, 1, null, "vim", {}])
    assert.equal(validate(invalid), false);
});

test("existing examples retain their shape and provenance", () => {
  const [, section] = referenceSections(reference, "## All settings");
  const schema = schemaForRecord(settingRecord(section, source, "2.1.261"));
  assert.equal(schema.type, "boolean");
  assert.deepEqual(schema.examples, [true]);
  assert.equal(
    schema["x-provenance"].evidence[0].fact,
    "existence-and-example",
  );
});

test("explicit primitive types work without examples", () => {
  for (const type of [
    "string",
    "Boolean",
    "number",
    "integer",
    "object",
    "array",
  ]) {
    assert.deepEqual(schemaFromDocumentedType(type), {
      type: type.toLowerCase(),
    });
  }
  assert.deepEqual(
    schemaFromDocumentedType('string, `"one"`, `"two"`, or `"three"`'),
    { type: "string", enum: ["one", "two", "three"] },
  );
});

test("unknown and ambiguous type descriptions remain unconstrained", () => {
  const [section] = referenceSections(reference, "## All settings");
  for (const type of [
    "",
    "custom value",
    "string or Boolean",
    'string, for example `"classic"`',
    'string, `"classic"` or any other value',
  ]) {
    const schema = schemaForRecord(
      settingRecord({ ...section, type }, source, "2.1.261"),
    );
    assert.equal(schema.type, undefined);
    assert.equal(schema.enum, undefined);
    assert.equal(schema["x-type-status"], "unverified");
    assert.equal(schema["x-provenance"].evidence[0].fact, "existence");
  }
});

// Upstream moved "All settings" from `##` to `#`, which halted every generator
// while the per-key sections below it were unchanged. Match on heading text so
// a heading-level change alone cannot break generation again.
test("the settings anchor is found at any heading level", () => {
  const expected = referenceSections(reference, "## All settings").map(
    (section: { key: string }) => section.key,
  );
  assert.ok(expected.length > 0);

  for (const level of ["#", "##", "###"]) {
    const shifted = reference.replace(
      /^## All settings$/m,
      `${level} All settings`,
    );
    const keys = referenceSections(shifted, "## All settings").map(
      (section: { key: string }) => section.key,
    );
    assert.deepEqual(keys, expected);
  }
});

// Upstream joins the scope link to explanatory prose with a comma, and drops
// the bullets entirely from a key it has removed. Both shapes reached the
// generators as an unknown scope and blocked every live generation for days.
const driftedReference = `## All settings

### \`syncClaudeAiSkills\`

* **Scope**: [\`User, local, or managed\`](#scopes), and files passed with \`--settings\`. A repository can't turn it off for you.
* **Type**: Boolean
* **Default**: unset

### \`taskOutputMaxChars\`

<Warning>
  Removed in v2.1.277, together with the \`TaskOutput\` tool it sized.
</Warning>

Through v2.1.276, this key sized the output Claude received inline.
`;

test("a scope link followed by prose resolves to the linked scope", () => {
  const [section] = referenceSections(driftedReference, "## All settings");
  assert.equal(section.key, "syncClaudeAiSkills");
  const scopes = ["user", "local", "managed", "cli-settings"];
  assert.deepEqual(section.scopes, scopes);
  assert.deepEqual(settingRecord(section, source, "2.1.280").scopes, scopes);
});

test("a removed key that lost its bullets is excluded by version", () => {
  const [active, removed] = referenceSections(
    driftedReference,
    "## All settings",
  );
  assert.equal(removed.key, "taskOutputMaxChars");
  assert.equal(removed.bounds.maxVersion, "2.1.276");
  assert.equal(removed.scopes, null);
  assert.equal(settingRecord(removed, source, "2.1.280"), null);
  // The neighbouring key proves this fixture still yields records at all.
  assert.ok(settingRecord(active, source, "2.1.280"));
});

test("a missing settings anchor still fails loudly", () => {
  assert.throws(
    () => referenceSections(reference, "## Nonexistent section"),
    /Could not find section/,
  );
});

test("production markdown tables accept single-dash separator rows", () => {
  const tables = markdownTables(`| Variable | Purpose |
| :- | :- |
| \`ALPHA\` | first |`);
  assert.equal(tables.length, 1);
  assert.deepEqual(tables[0].rows, [["`ALPHA`", "first"]]);
});

// A reduced live-doc fixture keeps the desktop-only key's user-only scope.
const userScopeReference = `# All settings

## Agents, sessions, and worktrees

### \`worktree.location\`

Only the desktop app reads this key.

* **Scope**: [\`User\`](#scopes), in \`~/.claude/settings.json\` on the remote machine
* **Type**: string, an absolute path or one that starts with \`~/\`
* **Default**: unset

\`\`\`json settings.json theme={null}
{"worktree": {"location": "~/worktrees"}}
\`\`\`
`;

test("user-only settings preserve scope, nested example, and type", () => {
  const [section] = referenceSections(userScopeReference, "## All settings");
  assert.equal(section.key, "worktree.location");
  assert.deepEqual(section.scopes, ["user"]);
  const record = settingRecord(section, source, "2.1.309");
  assert.deepEqual(record.scopes, ["user"]);
  const schema = schemaForRecord(record);
  assert.equal(schema.type, "string");
  assert.deepEqual(schema.examples, ["~/worktrees"]);
});

test("unrecognized scopes still fail closed", () => {
  const [section] = referenceSections(
    userScopeReference.replace("[`User`]", "[`Unknown scope`]"),
    "## All settings",
  );
  assert.equal(section.scopes, null);
  assert.throws(
    () => settingRecord(section, source, "2.1.309"),
    /unknown scope "Unknown scope" for worktree.location/,
  );
});

test("the V2 base parser accepts the same live user-only fixture", async () => {
  const script = await readFile(
    resolve(repositoryRoot, "experiments/version-2/generate.mjs"),
    "utf8",
  );
  // Execute the actual base parser without its network and generation effects.
  const start = script.indexOf("const SCOPE_LABELS =");
  const end = script.indexOf("const settingsSections =", start);
  assert.ok(start >= 0 && end > start);
  const parse = new Function(
    `${script.slice(start, end)}; return referenceSections;`,
  )();
  const [section] = parse(userScopeReference, "## All settings");
  assert.deepEqual(section.scopes, ["user"]);
  assert.equal(section.key, "worktree.location");
});

// Upstream retired `feedbackDrafts` by date, not release, and dropped its
// bullets. The unknown empty scope blocked every live generation.
const dateRemovedReference = `## All settings

### \`feedbackDrafts\`

> [!WARNING]
>
> Removed on December 7, 2026, together with [Claude-drafted feedback](https://code.claude.com/docs/en/tools-reference.md#sendfeedback-tool-behavior).

### \`feedbackSurveyRate\`

* **Scope**: [\`Any file\`](#scopes)
* **Type**: number between \`0\` and \`1\`
* **Default**: unset
`;

test("a key removed on a date is excluded from the live release", async () => {
  const [removed, active] = referenceSections(
    dateRemovedReference,
    "## All settings",
  );
  assert.equal(removed.key, "feedbackDrafts");
  assert.equal(removed.removedOn, "December 7, 2026");
  assert.equal(settingRecord(removed, source, "2.1.346"), null);
  assert.deepEqual(settingRecord(active, source, "2.1.346").scopes, [
    "user",
    "project",
    "local",
    "managed",
    "cli-settings",
  ]);

  const script = await readFile(
    resolve(repositoryRoot, "experiments/version-2/generate.mjs"),
    "utf8",
  );
  const start = script.indexOf("const SCOPE_LABELS =");
  const end = script.indexOf("const settingsSections =", start);
  const parse = new Function(
    `${script.slice(start, end)}; return referenceSections;`,
  )();
  const [v2Removed] = parse(dateRemovedReference, "## All settings");
  assert.equal(v2Removed.removedOn, "December 7, 2026");
});
