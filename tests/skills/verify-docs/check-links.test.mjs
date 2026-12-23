import { test } from 'node:test';
import assert from 'node:assert';
import { checkLinks } from '../../../.rulesync/skills/verify-docs/scripts/check-links.mjs';

test('check-links - Ambiguous links are detected', async () => {
  const markdown = `
# 検出
[ここ](guide-ja.md)
[ こちら ](guide-space.md)
[HERE](guide-en.md)
[Click Here][click]
[this link][target]

[click]: click.md
[target]: target.md
`;

  const result = (await checkLinks(markdown, async () => {})).join('\n');
  assert.match(result, /\[要見直し\] L3 「ここ」 -> guide-ja\.md/);
  assert.match(result, /\[要見直し\] L4 「こちら」 -> guide-space\.md/);
  assert.match(result, /\[要見直し\] L5 「HERE」 -> guide-en\.md/);
  assert.match(result, /\[要見直し\] L6 「Click Here」 -> click\.md/);
  assert.match(result, /\[要見直し\] L7 「this link」 -> target\.md/);
});

test('check-links - Non-ambiguous forms are ignored', async () => {
  const markdown = `
# 非検出
![ここ](image.png)
<https://example.com/here>
[here]: definition.md
\`[here](inline-code.md)\`
[詳細な設定](settings.md)
[リンク](links.md)

\`\`\`markdown
[here](fenced-backtick.md)
\`\`\`

~~~markdown
[こちら](fenced-tilde.md)
~~~
`;

  const result = (await checkLinks(markdown, async () => {})).join('\n');
  assert.match(result, /\[曖昧なリンク文言\]\n  なし/);
  assert.doesNotMatch(result, /\[要見直し\]/);
});

test('check-links - コードフェンスの終了後は検出を再開する', async () => {
  const markdown = `
\`\`\`markdown
[here](fenced.md)
\`\`\`
[こちら](after-fence.md)
~~~markdown
[here](fenced.md)
~~~
[ここ](after-tilde.md)
`;

  const result = (await checkLinks(markdown, async () => {})).join('\n');
  assert.doesNotMatch(result, /fenced\.md/);
  assert.match(result, /\[要見直し\] L5 「こちら」 -> after-fence\.md/);
  assert.match(result, /\[要見直し\] L9 「ここ」 -> after-tilde\.md/);
});

test('check-links - Reachability check via mock fetch', async () => {
  const markdown = `
[良いリンク](https://example.com/good)
[悪いリンク](https://example.com/bad)
`;
  const mockFetch = async (url, options) => {
    if (url === 'https://example.com/bad') {
      return { ok: false, status: 404 };
    }
    return { ok: true, status: 200 };
  };

  const result = (await checkLinks(markdown, mockFetch)).join('\n');
  assert.doesNotMatch(result, /良いリンク/);
  assert.match(result, /悪いリンク.*到達不可: 404/);
});

test('check-links - 到達性の指摘を曖昧な文言と別の節へ出す', async () => {
  const markdown = `
[こちら](https://example.com/bad)
`;
  const mockFetch = async () => ({ ok: false, status: 404 });

  const result = (await checkLinks(markdown, mockFetch, { checkReachability: true })).join('\n');
  const ambiguousSection = result.split('[リンクの到達性]')[0];
  const reachabilitySection = result.split('[リンクの到達性]')[1];

  assert.match(ambiguousSection, /\[要見直し\] L2 「こちら」/);
  assert.doesNotMatch(ambiguousSection, /到達不可/);
  assert.match(reachabilitySection, /到達不可: 404/);
});

test('check-links - 全件が通信エラーならスキップとして報告する', async () => {
  const markdown = `
[設定の手引き](https://example.com/a)
[運用の手引き](https://example.com/b)
`;
  const mockFetch = async () => { throw new Error('getaddrinfo ENOTFOUND'); };

  const result = (await checkLinks(markdown, mockFetch, { checkReachability: true })).join('\n');
  assert.match(result, /スキップ: ネットワークへ到達できない（対象 2 件）/);
  assert.doesNotMatch(result, /到達不可/);
});

test('check-links - 一部だけが通信エラーなら該当するリンクを確認不可として報告する', async () => {
  const markdown = `
[設定の手引き](https://example.com/a)
[運用の手引き](https://example.com/b)
`;
  const mockFetch = async (url) => {
    if (url === 'https://example.com/b') throw new Error('socket hang up');
    return { ok: true, status: 200 };
  };

  const result = (await checkLinks(markdown, mockFetch, { checkReachability: true })).join('\n');
  assert.match(result, /\[確認不可\] L3 「運用の手引き」/);
  assert.doesNotMatch(result, /スキップ|設定の手引き/);
});

test('check-links - HEADを拒否するサイトをGETで確かめ直す', async () => {
  const markdown = `
[設定の手引き](https://example.com/a)
[運用の手引き](https://example.com/b)
`;
  const mockFetch = async (url, { method }) => {
    if (method !== 'GET') return { ok: false, status: 405 };
    return url === 'https://example.com/a' ? { ok: true, status: 200 } : { ok: false, status: 404 };
  };

  const result = (await checkLinks(markdown, mockFetch, { checkReachability: true })).join('\n');
  assert.doesNotMatch(result, /設定の手引き/);
  assert.match(result, /「運用の手引き」.*到達不可: 404/);
});

test('check-links - 到達性を求めない場合は節自体を出さない', async () => {
  const markdown = `
[設定の手引き](https://example.com/a)
`;
  let called = false;
  const mockFetch = async () => { called = true; return { ok: true, status: 200 }; };

  const result = (await checkLinks(markdown, mockFetch, { checkReachability: false })).join('\n');
  assert.doesNotMatch(result, /\[リンクの到達性\]/);
  assert.equal(called, false);
});

test('check-links - 曖昧でない参照リンクも到達性検査の対象にする', async () => {
  const markdown = [
    '',
    '[設定の手引き][guide]',
    '',
    '[guide]: https://example.com/guide',
    ''
  ].join('\n');
  const seen = [];
  const mockFetch = async (url) => { seen.push(url); return { ok: true, status: 200 }; };

  const result = (await checkLinks(markdown, mockFetch, { checkReachability: true })).join('\n');
  assert.deepEqual(seen, ['https://example.com/guide']);
  assert.match(result, /\[曖昧なリンク文言\]\n  なし/);
  assert.match(result, /1 件すべて到達可能/);
});
