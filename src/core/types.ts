/** 1本の筆跡。座標・太さは「設計空間」(width x height) のpx */
export interface Stroke {
  /** x,y の交互配列 */
  pts: Float32Array;
  /** 各点の線幅 */
  w: Float32Array;
  /** インク色 [r,g,b] */
  color: [number, number, number];
  /** 全長(px) */
  length: number;
  /** ベタ塗り・ハッチングの線（ペンを大きく持ち上げずに続けて塗る） */
  fill?: boolean;
}

/** 描画データ（ストロークの集合）。完成画像もアニメーションもこれだけから描く */
export interface Drawing {
  width: number;
  height: number;
  strokes: Stroke[];
  seed: number;
}
