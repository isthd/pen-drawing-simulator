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

  /**
   * アニメ・イラスト用の設定。画像がイラストと判定されたときだけ使う。
   * 主線の中心線を一本で取り、ベタ塗りは塗りつぶし、色の境目は OKLab の色差で取る（src/core/illust.ts）
   */
  illustration: {
    /** false にすると常に写真用の処理を使う */
    enabled: true,
    detect: {
      /** 判定用に縮小するサイズ（長辺px） */
      sampleLongSide: 400,
      /** 隣接画素との差（0〜255）がこれ以下なら「平坦」、textureDiff 以下なら「質感」 */
      flatDiff: 6,
      textureDiff: 24,
      /** 平坦な画素がこれ以上、かつ質感の画素がこれ以下ならイラストとみなす */
      minFlat: 0.55,
      maxTexture: 0.18,
    },
    /** 解析解像度（長辺px）。小さい画像は最大 maxUpscale 倍まで拡大して細い線も正確にたどる */
    analysisLongSide: 1200,
    maxUpscale: 2,
    /** JPEGノイズのならし（OKLab のバイラテラル） */
    smoothIterations: 1,
    smoothSigmaS: 1.2,
    smoothSigmaR: 0.035,
    ink: {
      /** この半径（解析長辺1000pxあたり）より細い暗い線を主線とみなす */
      closeRadiusPer1000: 5,
      /** 周囲との明るさの差（OKLab L）がこれ以上なら主線 */
      contrast: 0.16,
      /** これより暗い部分（OKLab L）は主線・ベタとみなす */
      absDark: 0.40,
      /** 大きな暗い面と主線を分けるため、上の値をここまで下げて試す */
      minAbsDark: 0.16,
      maxLightness: 0.78,
      minAreaPer1000: 6,
    },
    fill: {
      /** 主線がこの半径（解析px/1000）より太い部分はベタとして塗りつぶす */
      minRadiusPer1000: 3.2,
      /** 典型的な主線の半径のこの倍率より太い部分だけをベタにする（線の交点を塗りつぶさない） */
      lineRatio: 2.0,
      /** ベタの芯（十分太い部分）がこの面積（解析px/1000²）未満なら線の一部とみなす */
      minCoreAreaPer1000: 12,
      /** ベタの縁取り線の半径（解析px） */
      outlineRadius: 0.8,
      /** 塗りの斜線の角度・線幅（ペン幅に対する倍率）・間隔（線幅に対する倍率） */
      angleDeg: -55,
      widthRatio: 1.25,
      /** 小さい塊（瞳・まつ毛など）は隙間なく塗る。大きい面は粗いハッチング */
      solidSpacing: 0.7,
      hatchSpacing: 2.3,
      solidMaxAreaPer1000: 4000,
      /** ベタの芯がこの割合（画面に対する）を超える暗い面は、ベタではなくハッチングにする */
      maxSolidAreaRatio: 0.012,
      /** ベタは周り（白目・肌など）よりこれ以上暗いこと（OKLab L の差）。黒髪の陰などはハッチングに回す */
      minContrast: 0.18,
      /** 周りの明るさは、暗い方からこの割合の位置の値を使う */
      contrastQuantile: 0.3,
      /** ベタにするのは平均の明るさ（OKLab L）がこれ以下の塊だけ（口など色の付いた形は輪郭線に） */
      maxLightness: 0.45,
      /** 塊の最も太い所の半径が、ベタの基準の半径のこの倍率未満なら線の合流とみなす */
      minPeakRatio: 1.3,
      /** 主線にならなかった暗い面（黒髪など）のハッチング間隔（線幅に対する倍率、0で無効） */
      toneSpacing: 3.2,
      toneMinAreaPer1000: 150,
      /** 画面のこの割合以上が暗い（夜景など）ときはハッチングしない */
      toneMaxAreaRatio: 0.45,
    },
    color: {
      sigma: 0.8,
      /** 色の境目とみなす色差（OKLab ΔE）。主線のある絵では影の境目を拾いすぎないよう高め */
      high: 0.055,
      highLined: 0.11,
      lowFactor: 0.5,
      /** 色相・彩度の差の重み（明るさが近い色の境目を拾う） */
      chromaWeight: 1.4,
      /** 主線からこの距離（解析px/1000）以内の色の境目は主線と重なるので捨てる */
      inkGapPer1000: 3.2,
      minAreaPer1000: 8,
      /** 平行に並ぶ2本の境目がこの間隔（解析px/1000）以内なら、強い方の1本にまとめる */
      doubleGapPer1000: 6,
      /** 主線の骨格画素数が (幅+高さ)×この値 を超えたら「主線のある絵」 */
      linedMinSkelRatio: 0.6,
      /** 色差が high×strongFactor 以上で最も太い線に */
      strongFactor: 3,
      minRadius: 0.6,
      maxRadius: 1.0,
    },
    trace: {
      simplifyEpsilon: 0.45,
      minStrokeLength: 6,
      joinDistance: 2.5,
      joinMaxAngleDeg: 45,
    },
    pen: {
      /** 元の主線の強弱をしっかり反映し、揺れは控えめに（形を崩さない） */
      pressureInfluence: 0.85,
      minWidthRatio: 0.5,
      maxWidthRatio: 3.5,
      wobbleAmpPer1000: 0.45,
      wobbleWavelengthPer1000: 90,
      widthNoise: 0.1,
      /** ベタ塗りの線の揺れ（通常の揺れに対する倍率） */
      fillWobble: 0.35,
    },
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
    /** 移動距離が対角線のこの割合未満なら、ペンを持ち上げる間を短くする */
    nearTravelRatio: 0.04,
    /** ベタ塗り（ハッチング）の線の間の、ペンを持ち上げる間の倍率 */
    fillLiftScale: 0.25,
    /** ベタ塗り（ハッチング）は素早く引く（描画速度の倍率） */
    fillSpeed: 1.8,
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
