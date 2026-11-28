# ペン画シミュレーター

写真をまとめて「黒インクのペンで手描きしたような線画」に変換するウェブアプリです。
描いている途中の様子をアニメーションで再生し、MP4 / GIF として保存することもできます。

- 処理はすべてブラウザ内で完結します（画像はサーバーに送信されません）
- 変換はAIではなく画像処理（バイラテラルフィルタ → Canny 輪郭抽出 → 細線化 → ストローク化）で行います
- アニメ絵・イラストは自動で判定し、専用の抽出に切り替えます（主線を二重線にせず一本で描く、瞳やまつ毛のベタは塗りつぶす、黒髪などの暗い面はハッチング、色の境目は OKLab の色差で拾う）
- 公開ページ: https://isthd.github.io/pen-drawing-simulator/

## ローカルでの起動方法

Node.js 20 以上が必要です。

```bash
npm install
npm run dev
```

表示された URL（通常 http://localhost:5173/ ）をブラウザで開きます。

本番用ビルドの確認:

```bash
npm run build
npm run preview
```

## デプロイ方法（GitHub Pages）

`main` ブランチに push すると、GitHub Actions（`.github/workflows/deploy.yml`）が自動でビルドして GitHub Pages に公開します。

初回のみ、リポジトリの **Settings → Pages → Build and deployment → Source** を **GitHub Actions** にしてください。

リポジトリ名を変える場合は `vite.config.ts` の `base`（`/pen-drawing-simulator/`）も合わせて変更してください。

## パラメータの調整場所

仕上がりに関する値はすべて **`src/config.ts`** にまとめています。

| 項目 | 主な値 |
| --- | --- |
| 画像サイズ | `maxOutputLongSide`（出力PNGの長辺上限）, `analysisLongSide`（線を抽出する解像度） |
| 線の抽出 | `extract.*`（模様のならし具合、輪郭の量 `targetEdgeRatio` など） |
| ストローク化 | `trace.*`（短い線の除去、線の連結） |
| アニメ・イラスト | `illustration.*`（写真との判定、主線・ベタ・ハッチング・色の境目の抽出、イラスト用のペン設定。`enabled: false` で常に写真用の処理） |
| ペンの表現 | `pen.*`（線幅、揺れ、インクだまり、書き終わりの抜け、インク色） |
| 紙 | `paper.*`（紙の色、粒状ノイズ） |
| アニメーション | `animation.*`（1枚あたりの描画時間、ペンを持ち上げる間、サムネイルの同時再生数） |
| 動画・GIF | `video.*`（サイズ、fps、ビットレート、GIFの色数） |

## 構成

```
src/
  config.ts              内部パラメータ
  main.ts                UI（アップロード・一覧・比較表示・保存）
  core/
    pipeline.ts          写真／イラストの判定と抽出の切り替え
    extract.ts           グレースケール化・バイラテラル・Canny・細線化（写真用）
    illust.ts            アニメ・イラスト用の抽出（主線の中心線・ベタ・ハッチング・色の境目）
    trace.ts             細線 → 折れ線、間引き、連結
    strokes.ts           手描き風ストローク化（揺れ・筆圧）と描く順番
    timeline.ts          描画タイミング（緩急・カーブでの減速・ペンを持ち上げる間）
    render.ts            紙・インク・ペン先の描画、アニメーター
  workers/
    convert.worker.ts    変換（Web Worker）
    export.worker.ts     MP4（WebCodecs + mp4-muxer）/ GIF（gifenc）の書き出し
  ui/exporter.ts         書き出しの呼び出しと MediaRecorder へのフォールバック
```
