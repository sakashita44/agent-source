import { test } from 'node:test';
import assert from 'node:assert';
import { checkStructure } from '../../../.rulesync/skills/verify-docs/scripts/check-structure.mjs';

test('check-structure - detects structure correctly', () => {
  const markdown = `
# Title

## Section 1
Content

## Section 2
- Item A
- Item B
- Item C
- Item D
- Item E

## Section 3
### Sub 3.1
### Sub 3.2
### Sub 3.3

### Sub 3.4
  `;

  const result = checkStructure(markdown).join('\n');
  assert.match(result, /\[同一階層の見出し数\]/);
  assert.match(result, /\[確認\] L8 付近のリストに同一階層の項目が 5 個/);
  
  assert.match(result, /\[注意\] 「Section 3」直下に H3 が 4 個: Sub 3\.1 \/ Sub 3\.2 \/ Sub 3\.3 \/ Sub 3\.4/);
});

test('check-structure - skip level detection', () => {
  const markdown = `
# Title
### Bad Sub
`;
  const result = checkStructure(markdown).join('\n');
  assert.match(result, /\[要見直し\] L3 「Bad Sub」: H1 の直後に H3（中間階層が欠落）/);
});

test('check-structure - 問題のない文書を指摘しない', () => {
  const markdown = `
# Title

## Section 1
### 目的
### 手順

\`\`\`\`markdown
\`\`\`bash
# comment
\`\`\`
#### comment
\`\`\`\`

## Section 2
### 目的
### 手順
- Item A
- Item B

# Appendix

## 用語
`;
  const result = checkStructure(markdown).join('\n');
  assert.doesNotMatch(result, /comment/);
  assert.match(result, /\[同一階層の見出し数\]\n  なし/);
  assert.match(result, /\[見出しレベルの飛び\]\n  なし/);
  assert.match(result, /\[リストの項目数\]\n  なし/);
  assert.match(result, /\[対等な節の下位構成\]\n  不一致なし/);
});

test('check-structure - 対等な節の下位構成が一部だけ異なる場合に報告する', () => {
  const markdown = `
# Title

~~~bash
# comment
~~~

## Section 1
### 目的
### 手順

## Section 2
### 目的
`;
  const result = checkStructure(markdown).join('\n');
  assert.match(result, /「Title」直下の H2: 下位構成が部分的にしか一致しない/);
});

test('check-structure - 異なる親の同名見出しを別グループとして集計・比較する', () => {
  const markdown = `
# T
## A
### 手順
#### a1
##### 目的
##### 入力
#### a2
## B
### 手順
#### b1
##### 目的
##### 出力
#### b2
`;
  const result = checkStructure(markdown).join('\n');
  assert.match(result, /\[同一階層の見出し数\]\n  なし/);
  assert.match(result, /\[対等な節の下位構成\]\n  不一致なし/);
});

test('check-structure - 同じ親または文書直下に並ぶ同名見出しも別グループとして集計・比較する', () => {
  const markdown = `
# 同名トップ
## c1
### 概要
### 詳細
## c2
# 同名トップ
## d1
### 概要
### 制約
## d2
`;
  const result = checkStructure(markdown).join('\n');
  assert.match(result, /\[同一階層の見出し数\]\n  なし/);
  assert.match(result, /\[対等な節の下位構成\]\n  不一致なし/);
});

test('check-structure - 同名の親見出しごとに独立して閾値超過と下位構成不一致を報告する', () => {
  const markdown = `
# T
## A
### 手順
#### a1
#### a2
#### a3
## B
### 手順
#### b1
##### 目的
##### 入力
#### b2
##### 目的
`;
  const lines = checkStructure(markdown);
  const countStart = lines.indexOf('[同一階層の見出し数]');
  assert.notEqual(countStart, -1);
  const countEnd = lines.indexOf('', countStart);
  const countSection = lines.slice(countStart + 1, countEnd === -1 ? lines.length : countEnd);
  assert.deepEqual(countSection, ['  [注意] 「手順」直下に H4 が 3 個: a1 / a2 / a3']);

  const mismatchStart = lines.indexOf('[対等な節の下位構成]');
  assert.notEqual(mismatchStart, -1);
  const mismatchEnd = lines.indexOf('', mismatchStart);
  const mismatchSection = lines.slice(mismatchStart + 1, mismatchEnd === -1 ? lines.length : mismatchEnd);
  assert.equal(mismatchSection[0], '  「手順」直下の H4: 下位構成が部分的にしか一致しない');
  assert.equal(mismatchSection[1], '      b1: 目的 / 入力');
  assert.equal(mismatchSection[2], '      b2: 目的');
});
