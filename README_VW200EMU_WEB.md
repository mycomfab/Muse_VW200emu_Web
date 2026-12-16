# VW-200 Pseudo Emulator（Web版）

IBM ChipCard VW-200 用プログラム（.psa）をブラウザで実行する
「もどき（Pseudo）」エミュレータです。S1C88 CPU コアとシステム API の
HLE 再実装によるもので、完全なエミュレータではありません
（一部 API はスタブ、フォントは代替品、サウンドは近似）。

IBM の ROM/BIOS やプログラム本体は含んでいません。

## 使い方

`index.html` をブラウザで開くか、このフォルダを静的ホスティング
（GitHub Pages など）に置いてください。画面の「.psa を開く」から
手元の .psa ファイルを選ぶか、ドラッグ＆ドロップすると実行します。

- セーブデータ（SRAM）はプログラムごとにブラウザの localStorage へ
  自動保存され、次回起動時に復元されます
- キーパッドは実機を連想させる配置です（左に10キー、右に4方向十字＋中央OK）
- キーボードでも操作できます（方向キー、Enter=OK、Esc/C=C/CE、数字・%・.・演算子）
- EXIT キーでプログラムを終了して選択画面に戻ります
- SOUND キーで音の ON/OFF が切り替わります

## 動作確認済みプログラム

- チップルージュ α5（VWROUGE.PSA）
https://www.asahi-net.or.jp/~qx5k-iskw/chipcard/index.html
- EAT MAN Ver 2.20（VWEAT220.PSA）
https://www.asahi-net.or.jp/~qx5k-iskw/chipcard/index.html

プログラムファイルは同梱していません。権利のあるものだけを実行してください。

## 制限事項

- フォントは Noto Sans CJK 由来の代替フォントROMで、字形は実機と少し異なります
- サウンドはレジスタ書き込みからの近似再生です
- 実機 VW-200 での動作確認はしていません
- 速度は実機らしく感じるよう校正したもの（実効約1MHz相当）で、サイクル正確ではありません

## ライセンス

MIT（LICENSE 参照）。代替フォントデータは SIL Open Font License 1.1 の
Noto Sans CJK 由来です（NOTICE 参照）。

"IBM"、"ChipCard"、"VW-200" は各所有者の商標です。本プロジェクトは
IBM と提携・公認関係にありません。画面デザインはオリジナルの解釈で、
製品の意匠・ロゴ・アートワークを複製したものではありません。
