/** HWP 선 굵기는 mm 자체가 아닌 아래 표의 색인으로 직렬화한다. */
export const BORDER_WIDTH_MM = [0.1, 0.12, 0.15, 0.2, 0.25, 0.3, 0.4, 0.5, 0.6, 0.7, 1, 1.5, 2, 3, 4, 5];
export const BORDER_WIDTH_OPTIONS = BORDER_WIDTH_MM.map((mm, index) => [
  String(index), `${mm < 1 ? mm : mm.toFixed(1)}mm`,
]);
