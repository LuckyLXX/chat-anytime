export interface PptxPreviewerOptions {
  renderer?: string;
  width?: number;
  height?: number;
  mode?: "list" | "slide";
}

export interface PptxPreviewerInstance {
  readonly slideCount: number;
  currentIndex: number;
  preview(file: ArrayBuffer): Promise<unknown>;
  renderSingleSlide(slideIndex: number): void;
  destroy(): void;
}

export declare function init(dom: HTMLElement, options: PptxPreviewerOptions): PptxPreviewerInstance;
