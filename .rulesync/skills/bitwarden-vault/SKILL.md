---
name: bitwarden-vault
description: >-
  Use when a task needs a secret stored in the user's Bitwarden vault without
  seeing it, or needs to take stock of or tidy up the vault, such as listing
  items with their URIs, usernames, card metadata, and passkey registrations to
  reconcile them with a credential ledger, comparing secret fields across items
  without revealing values, reading notes, renaming items, updating their notes,
  URIs, and usernames, adding, updating, or removing custom fields, creating or
  updating items whose secret values the user enters directly in the window,
  listing and creating folders, moving one or more items between folders,
  reading the public key and fingerprint of an SSH key item to compare it with a
  local key, checking password strength and reuse, registering a secret as a
  GitHub Actions secret, refreshing sudo authentication on a remote host over
  ssh, or generating and saving a new random password or passphrase. A broker
  process in a window on the user's Windows desktop holds the unlocked vault and
  asks the user to approve each transfer.
---

# Bitwarden Vault

利用者の Bitwarden の保管庫にある秘密値を、エージェントが直接参照せずに利用する。保管庫のロック解除と秘密値の受け渡しは、利用者のデスクトップ上のウィンドウで動作する仲介プロセスが担う。エージェントは付属スクリプトを用いて仲介プロセスへ要求を送信し、成否のみを受け取る。

この Skill は Windows でのみ動作する。実行には、ネイティブ版の Bitwarden CLI の実行ファイル（`bw.exe`）が `PATH` にあり、ログイン済みであることを要する。npm で導入した Bitwarden CLI（`bw.cmd`）は対象外とする。`gh-secret` への送信には GitHub CLI（`gh`）の認証を要する。

## 仲介プロセスの起動

各操作の前に仲介プロセスを起動する。起動済みの場合は何もしない。

```bash
node <Skill のディレクトリ>/scripts/bw-vault.mjs start --client <エージェントの製品名>
```

付属スクリプトのすべてのコマンドに、`--client` で自身の呼び名を指定すること。呼び名は、利用者が指示した名前があればその名前とし、なければ製品名（`Claude Code`、`Codex`、`Antigravity` など）とする。仲介プロセスは、どのエージェントからの要求かをこの呼び名で利用者に表示する。以下の例では `--client` を省略する。

起動すると新しいウィンドウが表示されるため、利用者にそのウィンドウでマスターパスワードの入力を依頼する。`start` は最大 90 秒間、ロック解除を待機する。`start` の応答の `unlocked` が `false` の場合は、利用者にマスターパスワードの入力を依頼したうえで `wait` を実行し、ロック解除が完了してから作業を再開する。

```bash
node <Skill のディレクトリ>/scripts/bw-vault.mjs wait [--timeout <分>]
```

バックグラウンド実行など完了の通知を受け取れるエージェントは、`--timeout` を指定せず、完了の通知が届く実行方法で `wait` を起動してロック解除または仲介プロセスの終了まで待機する。完了の通知を受け取れないエージェントは、コマンドの時間制限より短い `--timeout`（1〜720 の整数）を指定して `wait` を実行し、`--timeout` で指定した時間が経過してエラーが返った場合は再実行する。`wait` は、待機中にロックが解除されずにウィンドウが閉じた場合と、無操作の時間切れで仲介プロセスが終了した場合に、それぞれを区別するエラーで終了する。

利用者がウィンドウで 15 分間操作しない場合は、保管庫がロックされ、仲介プロセスが終了する。ロックの解除前も同様に、15 分以内にマスターパスワードが入力されない場合は終了する。要求の送信は操作に含まれない。作業完了後は `stop` を実行して仲介プロセスを終了させること。

利用者が明示的に指示した場合に限り、`start` に `--idle-minutes <分>` を付けて、ロックまでの時間を 15〜720 分の範囲で延ばしてよい。夜間の長時間のテストなど、作業の途中で利用者が操作できない場合に用いる。延ばした時間はウィンドウの冒頭に表示され、利用者はロックを解除する前に確認できる。起動中の仲介プロセスではこの時間を変更できないため、変更する場合は `stop` を実行してから、時間を指定し直して起動すること。

```bash
node <Skill のディレクトリ>/scripts/bw-vault.mjs stop
```

Windows の Codex では、仲介プロセスの起動と付属スクリプトの実行をサンドボックスの外で行う。サンドボックス内からは、ウィンドウを開けない場合や、仲介プロセスの待受ポートへ接続できない場合がある。

## 操作

`send`、`generate`、`create`、`edit`、`move`、`folder-create` と、内容のある項目を対象とする `notes` は、仲介プロセスのウィンドウで利用者が承認した場合に限り実行される。`--reason` には、利用者が承認の可否を判断できるよう、目的と影響を日本語で具体的に指定すること。応答の `approved` が `false` の場合は、利用者が要求を拒否したことを示す。拒否時に利用者が入力した理由は `reason` に返される。`reason` が `null` でない場合は、その理由に沿って対応を見直すこと。`reason` が `null` の場合は、理由を利用者に確認し、同じ要求を繰り返さないこと。ただし `cancelled` が `true` の場合は、利用者が拒否したのではなく、仲介プロセスの終了によって要求が取り消されている。`start` で仲介プロセスを起動し直してから、同じ要求をやり直してよい。また、`inputCancelled` が `true` の場合は、承認の後に利用者が秘密値の入力を中止しており、何も保存されていない。利用者の意向を確認せずに、同じ要求を繰り返してはならない。

秘密値をチャット、`--notes`、`--set-fields` の `text` フィールドで受け渡してはならない。利用者が知っている秘密値は `--prompt` で入力してもらう。

承認を求める操作は、利用者が承認するまで応答を返さない。コマンドの実行に時間制限があるエージェントでは、制限を 10 分程度に設定すること。応答を待たずに付属スクリプトが中断された場合、その要求は取り消され、利用者が後から承認しても実行されない。

項目名の一覧を取得する。応答には項目名、フォルダ、種別、パスワードの有無が含まれる。アーカイブした項目とゴミ箱の項目は含まれない。

```bash
node <Skill のディレクトリ>/scripts/bw-vault.mjs list [--search <文字列>] [--with <追加の情報>]
```

`--with` には、棚卸しなどで必要な追加の情報だけを、次の値からコンマ区切りで指定する。応答が大きくなるため、不要な情報は指定しないこと。いずれも秘密値を含まないため、承認なしで返される。

- `uris`: URI と、URI ごとの自動入力の判定方法（`default`、`domain`、`host`、`startsWith`、`exact`、`regex`、`never`）。`default` は Bitwarden アプリの既定設定に従うことを示す。既定の設定そのものは取得できない
- `username`: ユーザー名
- `dates`: 作成日時、更新日時、パスワードの最終変更日時
- `fields`: カスタムフィールドの名前、種別、値の有無（`hasValue`）。リンクのフィールドでは、`hasValue` の代わりに参照先（`linkedTo`）を返す。値そのものは含まれない
- `flags`: メモと TOTP の有無、お気に入り、マスターパスワードの再要求の設定
- `sshKey`: SSH キーの項目の公開鍵とフィンガープリント（`SHA256:` で始まる形式）。秘密鍵は含まれない。SSH キー以外の項目では `null` となる。手元の鍵と照合する場合は、`ssh-keygen -lf <公開鍵のファイル>` が出力するフィンガープリントと比較すること
- `card`: カード項目のブランド、名義人、有効期限（月・年）、カード番号の下 4 桁。カード番号の全桁とセキュリティコード（CVV）は含まれない。カード以外の項目では `null` となる。空白とハイフンを除いたカード番号が 8 桁未満の項目と、数字以外を含む項目では、下 4 桁（`last4`）が `null` となる
- `passkeys`: ログイン項目に登録されたパスキーの `rpId`、`rpName`、`userName`、`userDisplayName`、`discoverable`、作成日時（`created`）。秘密鍵（`keyValue`）、識別子（`credentialId`、`userHandle`）、署名カウンタ（`counter`）は含まれない。パスキーがない項目では空配列となる

複数の項目間で、秘密値そのものを返さずに指定フィールドの値が一致するかを照合する。応答の `itemCount` には対象件数が、`fields` には指定フィールドごとの `groups`（2 件以上一致した項目名の組）と `missing`（未設定の項目一覧）が返される。値が設定されているが他のどの項目とも一致しない項目は、`groups` にも `missing` にも含まれない。対象に同名の項目がある場合は、その名前が `duplicateNames` に返される。`groups` と `missing` では同名の項目を区別できないため、`duplicateNames` が空でない場合は、Bitwarden での改名を利用者に依頼すること。秘密値を含まないため、承認なしで返される。

```bash
node <Skill のディレクトリ>/scripts/bw-vault.mjs compare --field <フィールド> (--item <項目名> [--item <項目名>...] | --search <文字列> | --all)
```

`--field` には次の値を指定する。複数の値を指定する場合は、コンマで区切るか、`--field` を複数回指定する。`--item` で対象を選ぶ場合は、重複なく 2 件以上を指定すること。

- `password`: ログイン項目のパスワード（完全一致）
- `totp`: ログイン項目の TOTP 設定値（完全一致）
- `card.number`: カード番号（空白とハイフンを除去して比較）
- `notes`: メモの本文（改行を `\n` に統一して比較）
- `field:<名前>`: 指定した名前のカスタムフィールドの値（種別を問わず完全一致）。同じ名前のフィールドが 1 つの項目に複数ある場合は、値が空でない最初のフィールドが比較される

フォルダの一覧を取得する。応答には、項目を含まない空のフォルダを含むフォルダ名とフォルダごとの項目数、フォルダに属さない項目の数が含まれる。`list` の応答には項目を含むフォルダしか出力されないため、`--folder` に指定するフォルダ名はこの一覧で確認すること。承認なしで返される。

```bash
node <Skill のディレクトリ>/scripts/bw-vault.mjs folders
```

新しいフォルダを作成する。同名のフォルダがすでに存在する場合は拒否される。Bitwarden では、`親/子` の形式で指定されたフォルダは入れ子のフォルダとして表示される。

```bash
node <Skill のディレクトリ>/scripts/bw-vault.mjs folder-create --name <フォルダ名> --reason <説明>
```

メモの本文と、テキストのカスタムフィールドの値を読み取る。対象は `--item` の繰り返し、`--search`、`--all` のいずれかで指定する。メモとテキストのフィールドが空の項目は承認なしで返される。空でない項目が含まれる場合は、仲介プロセスのウィンドウに内容が一覧表示され、利用者が 1 回の承認でまとめて許可する。隠しフィールドの値は返されない。メモにはリカバリーコードなどの秘密値が記録されている場合があるため、対象は作業に必要な項目に限定すること。

```bash
node <Skill のディレクトリ>/scripts/bw-vault.mjs notes (--item <項目名> [--item <項目名>...] | --search <文字列> | --all) --reason <説明>
```

項目の名前、メモ、URI、ユーザー名、フォルダ、パスワード、TOTP、およびカスタムフィールドを変更する。変更前と変更後の内容が仲介プロセスのウィンドウに表示され、利用者が承認した場合に限り保存される。承認を待つ間に別の場所で同じ項目が変更された場合は、保存されずにエラーとなる。

```bash
node <Skill のディレクトリ>/scripts/bw-vault.mjs edit --item <項目名> [--rename <新しい項目名>] [--notes <メモ> | --append-notes <追記する文>] [--uris <JSON>] [--username <ユーザー名>] [--folder <フォルダ名> | --no-folder] [--set-fields <JSON>] [--remove-field <名前>...] [--prompt <対象>...] [--clear <対象>...] --reason <説明>
```

- `--rename`: 新しい項目名は `{対象サービス}-{種別}-{ラベル}` の命名規則に従うこと（規則は `generate` の説明を参照のこと）。同名の項目がすでに存在する場合は拒否される
- `--notes`: メモ全体を置き換える。空文字列を指定するとメモを削除する。既存のメモを置き換える場合は、先に `notes` で内容を確認すること。記載内容は「項目の登録基準」を参照のこと
- `--append-notes`: 既存のメモの末尾に、改行を挟んで追記する。記載内容は「項目の登録基準」を参照のこと
- `--uris`: URI の一覧全体を置き換える。`[{"uri":"https://example.com","match":"host"}]` の形式の JSON 配列で指定し、`match` を省略すると `default` となる。既存の URI を残す場合は、`list --with uris` で取得した一覧に追加して指定すること。登録対象は「項目の登録基準」を参照のこと
- `--username`: ログイン項目のユーザー名を置き換える。空文字列を指定するとユーザー名を削除する
- `--folder`: 項目を指定したフォルダへ移動する。種別を問わず移動できる。フォルダ名は完全一致で照合され、存在しないフォルダは作成されずに拒否される。フォルダが必要な場合は、先に `folder-create` で作成すること。選定方法は「項目の登録基準」を参照のこと
- `--no-folder`: 項目のフォルダ指定を解除する
- `--set-fields`: カスタムフィールドを追加または更新する。`[{"name":"店番","type":"text","value":"001"},{"name":"有効","type":"boolean","value":true},{"name":"ログインID","type":"linked","linkedTo":"username"},{"name":"取引パスワード","type":"hidden"}]` のような空でない JSON 配列で指定する。同じ名前のフィールドが項目にある場合は値を更新し、ない場合は追加する。指定していないフィールドは変更されない。既存のフィールドの種別は変更できない。`hidden` に `value` は指定できず、値は `--prompt` で利用者に入力してもらう（既存の `hidden` フィールドを更新する場合も `--prompt` を併用する）。`text` の `value` は空にできない。`linkedTo` に指定できる値は、ログイン項目では `username` と `password` とする。カード項目と ID 項目ではエラーに示される一覧に従う
- `--remove-field`: 指定した名前のカスタムフィールドをフィールドごと削除する。繰り返し指定できる
- `--prompt`: 承認後に、利用者が仲介プロセスのウィンドウで値を入力する。繰り返し指定できる。対象は `password`、`totp`、`field:<名前>`（`hidden` フィールドだけ。同じ要求の `--set-fields` で追加するフィールドも指定できる）のいずれかとする。複数行の値は入力できない。`totp` には認証アプリ用のキーまたは otpauth の URI を入力する
- `--clear`: 対象の値だけを消去し、フィールドは残す。繰り返し指定できる。対象の書式は `--prompt` と同じであるが、`text` フィールドも指定できる

同名のカスタムフィールドが項目に複数ある場合は、その名前を指定した操作が拒否される。1 つの対象に対して複数の変更（同じフィールドへの `--set-fields` と `--remove-field`、`--prompt` と `--clear` など）は指定できない。ただし、同じ要求の `--set-fields` で定義した `hidden` フィールドに対する `--prompt` の併用は許可される。

複数の項目を、1 回の承認でまとめて同じフォルダへ移動する。対象は `--item` の繰り返しで指定し、`--search` と `--all` は受け付けない。すでに移動先フォルダに存在する項目は変更されず、応答の `unchanged` に出力される。保存の直前に、承認を待つ間に別の場所で変更された項目がないか照合され、1 件でも該当すればどの項目も移動されずにエラーとなる。保存の途中で失敗した場合は、失敗前に移動された項目がエラー情報に出力される。移動先のフォルダは「項目の登録基準」を参照して決定すること。

```bash
node <Skill のディレクトリ>/scripts/bw-vault.mjs move --item <項目名> [--item <項目名>...] (--folder <フォルダ名> | --no-folder) --reason <説明>
```

ログイン項目のパスワードの強度（0〜4）と、保管庫内での再利用回数を取得する。応答にパスワードそのものは含まれない。`--check-exposed` を指定すると、既知の漏えい事例に該当するかも照合される。照合では、パスワードのハッシュの先頭 5 文字が Have I Been Pwned へ送信されるため、利用者が漏えいの照合を求めた場合に限って指定すること。

```bash
node <Skill のディレクトリ>/scripts/bw-vault.mjs report [--check-exposed]
```

`status` は、仲介プロセスの状態に加えて、Bitwarden CLI の接続先サーバーの URL、最終同期日時、ログイン中のアカウントを `bitwarden` に返す。仲介プロセスを起動していなくても実行できる。

```bash
node <Skill のディレクトリ>/scripts/bw-vault.mjs status
```

項目のパスワードを GitHub Actions の secret に登録する。

```bash
node <Skill のディレクトリ>/scripts/bw-vault.mjs send gh-secret --item <項目名> --repo <owner/name> --name <Secret 名> [--env <環境名>] --reason <説明>
```

ssh で接続したリモートホストで `sudo -S -v` を実行し、sudo の認証を更新する。sudo の認証が失効し、`sudo -n` が失敗した場合に用いる。対象ホストにおいて、sudo の認証キャッシュがセッション間で共有される設定（sudoers の `timestamp_type=global`）を前提とする。仲介プロセスが `PATH` から解決する ssh は起動元のシェルによって異なるため、対象ホストへの認証に必要な鍵を使用できない場合がある。`--ssh` には、エージェント自身が対象ホストへ接続できた ssh の実行ファイルを、ドライブ文字から始まる Windows のパスで指定すること。パスは PowerShell の `(Get-Command ssh).Source` または `where.exe ssh` で確認できる。Git Bash の `command -v ssh` が返す `/usr/bin/ssh` の形式は受け付けられないため、`cygpath -w "$(command -v ssh)"` で変換する。`--host` には、`~/.ssh/config` の Host 名、ホスト名、`ユーザー名@ホスト名` のいずれかを指定する。

```bash
node <Skill のディレクトリ>/scripts/bw-vault.mjs send ssh-sudo --item <項目名> --host <ssh の接続先> --ssh <ssh.exe のパス> --reason <説明>
```

固定の送信先（`gh-secret`、`ssh-sudo`）では、利用者が「a」を入力して承認すると、仲介プロセスが終了するまで同じ項目と送信先の組み合わせが自動で承認される。

固定の送信先では対応できない場合に限り、任意のコマンドの標準入力へ秘密値を渡す。コマンドは `--` の後に引数の配列として指定し、シェルを介さずに起動される。利用者が毎回 `yes` を入力して承認する。秘密値を画面、ファイル、ネットワークへ出力するコマンドや、エージェントが後から参照できる場所へ書き込むコマンドを組み立てないこと。利用者が承認画面でコマンド全体を確認できるよう、秘密値を受け取るコマンドは、その値を必要とする処理だけに限定して短く保つこと。準備や後処理は別のコマンドとして実行する。

```bash
node <Skill のディレクトリ>/scripts/bw-vault.mjs send command --item <項目名> --reason <説明> -- <コマンド> [引数...]
```

`send` の応答に含まれる `exitCode` は、受け渡し先のコマンドの終了コードである。コマンドの出力は仲介プロセスのウィンドウにのみ表示されるため、失敗した場合は利用者にウィンドウの表示内容の確認を依頼すること。

ランダムな値を生成し、新しいログイン項目のパスワードとして保存する。既定の通常パスワード生成は、利用者が手動で入力する必要のない秘密値に用いる。パスフレーズは、利用者が手動で入力する秘密値として求めた場合に限って生成すること。項目名は `{対象サービス}-{種別}-{ラベル}` の形式とし、種別は `Token`、`Account`、`KeyPair`、`SymmetricKey` のいずれかとする。対象サービスには ASCII の英数字と `.` を、ラベルには ASCII の英数字と `.`、`_`、`-` を用いる。同名の項目がすでに存在する場合は拒否される。

```bash
node <Skill のディレクトリ>/scripts/bw-vault.mjs generate --name <項目名> [--folder <フォルダ名>] [--username <ユーザー名>] [--uris <JSON>] [--notes <メモ>] [--length <16〜128>] [--uppercase | --no-uppercase] [--lowercase | --no-lowercase] [--number | --no-number] [--special] --reason <説明>
node <Skill のディレクトリ>/scripts/bw-vault.mjs generate --name <項目名> [--folder <フォルダ名>] [--username <ユーザー名>] [--uris <JSON>] [--notes <メモ>] --passphrase [--words <3〜20>] [--separator <1文字>] [--capitalize] [--include-number] --reason <説明>
```

- `--folder`: 既存のフォルダ名を指定する。フォルダ名は完全一致で照合され、存在しないフォルダは拒否される。選定方法と省略時の扱いは「項目の登録基準」を参照のこと
- `--username`: 項目のユーザー名を登録する
- `--uris`: 項目の URI を登録する。形式は `edit` の `--uris` と同じである。登録対象は「項目の登録基準」を参照のこと
- `--notes`: 項目のメモを登録する。記載内容は「項目の登録基準」を参照のこと。メモの内容は承認画面に表示される
- `--length` / `--uppercase` / `--lowercase` / `--number` / `--special`: 既定の生成方式である通常パスワード生成の条件を指定する。`--length` は 16〜128 の範囲で指定し、既定値は 32 である。`--uppercase`、`--lowercase`、`--number` は既定で有効であり、それぞれ `--no-` 付きのオプションで無効にできる。`--special` は既定で無効である。少なくとも 1 つの文字種を有効にすること。`--passphrase` とは併用できない
- `--passphrase` / `--words` / `--separator` / `--capitalize` / `--include-number`: パスフレーズを生成する。`--words` は 3〜20 の範囲で指定し、既定値は 4 である。`--separator` には空白や制御文字を含まない 1 文字を指定し、既定値は `-` である。`--capitalize` を指定すると各単語の先頭が大文字になり、`--include-number` を指定すると数字が含まれる。通常パスワード生成のオプションとは併用できない

保存した値を利用する場合は、続けて `send` で受け渡す。保存後は、項目の用途と期限を利用者が台帳に記録できるよう、項目名を利用者に報告すること。

値を生成せずに新しいログイン項目を作成する。既存の認証情報や、外部サービスが発行した値を登録するときに用いる。パスワードを設定しない項目も作成できる。項目名の命名規則は `generate` と同じである。同名の項目がすでに存在する場合は拒否される。

```bash
node <Skill のディレクトリ>/scripts/bw-vault.mjs create --name <項目名> [--folder <フォルダ名>] [--username <ユーザー名>] [--uris <JSON>] [--notes <メモ>] [--set-fields <JSON>] [--prompt <対象>...] --reason <説明>
```

- `--folder`: 既存のフォルダ名を指定する。フォルダ名は完全一致で照合され、存在しないフォルダは拒否される。選定方法と省略時の扱いは「項目の登録基準」を参照のこと
- `--username`: 項目のユーザー名を登録する
- `--uris`: 項目の URI を登録する。形式は `edit` の `--uris` と同じである。登録対象は「項目の登録基準」を参照のこと
- `--notes`: 項目のメモを登録する。記載内容は「項目の登録基準」を参照のこと。メモの内容は承認画面に表示される
- `--set-fields`: カスタムフィールドを追加する。形式と制約は `edit` の `--set-fields` と同じである
- `--prompt`: 承認後に、利用者が仲介プロセスのウィンドウで値を入力する。対象と制約は `edit` の `--prompt` と同じである

## 項目の登録基準

`generate`、`create`、`edit`、`move` で項目を作成または変更する際は、次の基準に従うこと。

- URI: 利用者がブラウザでログインする項目（種別 `Account`）に限り、ログイン画面のオリジンを登録する。手で入力しない秘密値の項目（種別 `Token`、`SymmetricKey` など）には登録してはならない。Bitwarden は URI をもとに自動入力の候補を表示するため、Webhook URL などを登録するとそのサービスのログイン画面に候補として表示されてしまう。`localhost` など変わり得る接続先も登録してはならない
- メモ: 値の再配置や失効に必要な情報（用途、配置先、関連する項目名など）を記載する。運用手順の更新に伴う記述の食い違いを防ぐため、閲覧経路や手順など、リポジトリの文書が規定する変わり得る運用情報は記載してはならない。同様の理由から、作成時点の状態を記載した場合は、その状態が解消した時点で削除すること
- フォルダ: 項目構成を揃えるため、項目を作成または移動する前に、`folders` で既存のフォルダを、`list` で同種の項目（同じ種別や同じ対象サービス）のフォルダを確認し、それに合わせて `--folder` を指定する。`generate` と `create` で `--folder` を省略すると、フォルダに属さない項目になる。該当するフォルダがない場合は、作成するフォルダ名を利用者と決定する
- 外部サービスが発行する値: 秘密値をチャットやコマンド履歴に残さずに登録するため、`create --prompt password` を実行し、発行された値をウィンドウで利用者に入力してもらう。値の発行より先に項目が必要な場合に限り、`generate` で仮の値の項目を作成し、発行後に `edit --prompt password` を実行して実際の値をウィンドウで利用者に入力してもらう。仮の値である旨をメモに記載した場合は、実際の値との食い違いを残さないよう、書き換えの後にその記載を削除すること

## 禁止事項

- `bw unlock`、`bw get`、`bw serve` を実行すると秘密値やセッションキーがエージェントへ出力されるため、`bw` コマンドを直接実行しないこと
- 状態ファイル（`~/.local/agent-source/state/bitwarden-vault/broker.json`）のトークンを用いて、付属スクリプトを介さずに仲介プロセスへ要求を送信しないこと
- `send` や `generate` が失敗した場合に、秘密値を発行するコマンドや受け渡し先のコマンドを、秘密値が画面に出力される形で単体実行しないこと

## エラーへの対応

| エラー出力 | 対応 |
| --- | --- |
| `The bitwarden-vault broker is not running` | `start` を実行して仲介プロセスを起動する |
| `the vault is not unlocked yet` | 利用者にウィンドウでのマスターパスワードの入力を依頼し、`wait` でロック解除を待つ。bitwarden-vault のウィンドウが開いていない場合は、PC の再起動などによって状態ファイルだけが残されている可能性がある。利用者に状態ファイルの削除を依頼してから `start` を再実行する |
| `window closed before the vault was unlocked` | ウィンドウに表示された内容を利用者に確認し、原因を解消してから `start` を再実行する |
| `master password was not entered before its idle timeout` | 無操作の時間切れで仲介プロセスが終了したため、継続するかを利用者に確認してから `start` を再実行する |
| `--timeout passed` | ウィンドウが開いたままロックが解除されていないため、`wait` を再実行して待機を続ける。待機を取りやめる場合は、利用者にウィンドウを閉じるよう依頼する |
| `Lost the connection to the bitwarden-vault broker` | 利用者にウィンドウの表示内容の確認を依頼する。同じ要求を繰り返す前に、直前の要求が実行されたかを利用者に確認する |
| `No item is named` | `list` で項目名を確認する。項目名は完全一致で照合される |
| `No folder is named` | エラーに示された既存のフォルダ名から選択する。該当するフォルダがない場合は、作成するフォルダ名を利用者と決定し、`folder-create` で作成する |
| `folders are named` | 同名のフォルダが複数存在する。利用者に Bitwarden での改名を依頼する |
| `items are named` | 同名の項目が複数存在する。利用者に Bitwarden での改名を依頼する |
| `custom fields in ... are named` | 対象項目に同名のカスタムフィールドが複数存在する。利用者に Bitwarden で一意な名前へ改名するよう依頼する |
| `has no custom field named` | `list --with fields` で対象項目のカスタムフィールド名を確認する。新しく追加する場合は `--set-fields` を用いる |
| `has no password` | 項目にパスワードが設定されていない。利用者に対象項目を確認する |
| `does not follow the naming rule` | 命名規則に適合する項目名を利用者と決定する |
| `already exists` | 同名の項目またはフォルダが存在する。別の名前を利用者と決定する。フォルダの場合は、既存のフォルダを利用するかを利用者に確認する |
| `were changed elsewhere` | `list` で最新の内容を確認してから、`move` を再実行する |
| `Moved before the failure` | エラーに示された項目は移動済みである。仲介プロセスのウィンドウに表示された `bw` のエラーの確認を利用者に依頼し、残りの項目だけを対象に `move` を再実行する |
| `was changed elsewhere` | `list` や `notes` で最新の内容を確認してから、`edit` を再実行する |
| `The type of custom field ... cannot be changed` | 既存のカスタムフィールドの種別は変更できない。変更する場合は、`edit --remove-field` で削除した後に、別の要求の `--set-fields` で追加する |
| `is hidden, so its value cannot be given in the request` | `--set-fields` では `hidden` フィールドに `value` を指定できない。`value` を除き、`--prompt field:<名前>` を併用して利用者にウィンドウで入力してもらう |
| `Give only one change for each target` | 1 つの対象に複数の変更は指定できない。1 つの変更に絞って指定し直す |
| `Unknown --field value` | `compare` の `--field` には `password`、`totp`、`card.number`、`notes`、`field:<名前>` のいずれかを指定する |
| `at least two --item values to compare` | `compare` で `--item` を用いる場合は、照合する項目を重複なく 2 件以上指定する |
| `require --passphrase` | `--words`、`--separator`、`--capitalize`、`--include-number` は、`--passphrase` とあわせて指定する |
| `cannot be used with --passphrase` | `--passphrase` を指定する場合は、`--length`、`--uppercase`、`--no-uppercase`、`--lowercase`、`--no-lowercase`、`--number`、`--no-number`、`--special` を指定しない |
| `Enable at least one character set` | `generate` の通常パスワード生成では、少なくとも 1 つの文字種を有効にする |
| `Words must be an integer` / `Separator must be a single` | `--words` には 3〜20 の整数を、`--separator` には空白や制御文字を含まない 1 文字を指定する |
| `bw ... failed` | 仲介プロセスのウィンドウに表示された `bw` のエラーの確認を利用者に依頼する |
