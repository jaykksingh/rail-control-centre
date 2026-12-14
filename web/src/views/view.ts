export interface View {
  readonly el: HTMLElement;
  /** Called on every animation frame while the view is on screen. */
  update(): void;
}
