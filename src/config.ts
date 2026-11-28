/**
 * ペン画変換の内部パラメータ（開発者向け）。
 * ユーザー向けの調整UIは無いので、仕上がりを変えたい場合はここを編集してください。
 */
export const CONFIG = {
  /** 入力画像の長辺がこれより大きい場合は縮小（出力PNGの長辺もこの値が上限） */
  maxOutputLongSide: 2048,

  /** 線の抽出・ストローク化を行う解析解像度（長辺px）。大きいほど細かい線まで拾う */
  analysisLongSide: 900,

  extract: {
    /** 輪郭を残して細かい模様をならす（バイラテラルフィルタ）。回数・空間σ・色差σ */
    smoothIterations: 2,
    smoothSigmaS: 2.2,
    smoothSigmaR: 0.09,
    /** Canny 輪郭抽出の前ぼかしσ */
    cannySigma: 1.4,
    /** 強い輪郭とみなす画素の割合（画像の複雑さに応じて閾値を自動決定） */
    targetEdgeRatio: 0.022,
    /** 弱い輪郭の閾値 = 強い輪郭の閾値 × lowFactor（強い輪郭につながる部分だけ残る） */
    lowFactor: 0.42,
    /** 強い輪郭の閾値の下限（のっぺりした画像でノイズを拾わないため） */
    minHigh: 0.07,
    /** この画素数未満の孤立した輪郭は除去 */
    minComponentArea: 16,
  },

  trace: {
    /** Douglas-Peucker の許容誤差（解析px） */
    simplifyEpsilon: 0.7,
    /** この長さ（解析px）未満のストロークは除去 */
    minStrokeLength: 10,
    /** 端点同士がこの距離（解析px）以内で向きが近ければ連結 */
    joinDistance: 3.0,
    joinMaxAngleDeg: 50,
  },

  pen: {
    /** 基本の線幅（出力長辺1000pxあたりのpx） */
    baseWidthPer1000: 1.45,
    /** 元の線の太さを筆圧にどれだけ反映するか（0〜1） */
    pressureInfluence: 0.55,
    minWidthRatio: 0.45,
    maxWidthRatio: 2.0,
    /** 手描きの揺れの大きさ（出力長辺1000pxあたりのpx）と波長（px） */
    wobbleAmpPer1000: 0.9,
    wobbleWavelengthPer1000: 70,
    /** 線幅のムラ（±割合） */
    widthNoise: 0.18,
    /** 書き始めのインクだまり（倍率）と長さ（px/1000） */
    startBlob: 1.35,
    startBlobLengthPer1000: 4,
    /** 書き終わりの抜け：最後のこの割合で細くなる */
    endTaper: 0.18,
    endTaperMin: 0.3,
    /** インクの色（ストロークごとにわずかに変化） */
    inkColorDark: [22, 22, 24] as [number, number, number],
    inkColorLight: [44, 43, 42] as [number, number, number],
  },

  paper: {
    color: [250, 246, 236] as [number, number, number],
    /** 紙の粒状ノイズの強さ（0〜255） */
    grain: 7,
    fiber: 5,
  },

  animation: {
    /** 1枚あたりの描画時間（秒）。複雑さに応じてこの範囲に自動調整 */
    minDurationSec: 10,
    maxDurationSec: 18,
    /** 自然な描画速度（出力長辺1000pxあたり px/秒）。これで計算した時間を上の範囲に収める */
    nominalSpeedPer1000: 900,
    /** ペンを持ち上げて移動する間（ms, ランダム） */
    penLiftMinMs: 50,
    penLiftMaxMs: 200,
    /** カーブでの減速の強さ */
    curveSlowdown: 2.5,
    /** 描いた直後のインクのつやが消えるまで（秒） */
    wetInkSec: 0.7,
    /** サムネイルで同時に描くアニメーション数と再生速度倍率 */
    thumbConcurrent: 3,
    thumbSpeed: 1.6,
  },

  video: {
    mp4LongSide: 1080,
    mp4Fps: 30,
    mp4Bitrate: 4_000_000,
    gifLongSide: 480,
    gifFps: 12,
    gifColors: 48,
    leadInSec: 0.5,
    holdSec: 2,
  },
};

export type Config = typeof CONFIG;
