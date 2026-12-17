export interface PptxPreviewerOptions {
  renderer?: string;
  width?: number;
  height?: number;
  mode?: "list" | "slide";
}

export interface PptxDocumentModel {
  width: number;
  height: number;
  slides: unknown[];
}

export interface PptxHtmlRenderer {
  scale: number;
  wrapper: HTMLElement;
  renderPort: {
    width: number;
    height: number;
    left: number;
    top: number;
  };
  renderSlide(slideIndex: number): void;
}

export interface PptxPreviewerInstance {
  readonly slideCount: number;
  currentIndex: number;
  pptx?: PptxDocumentModel;
  htmlRender?: PptxHtmlRenderer;
  wrapper?: HTMLElement;
  preview(file: ArrayBuffer): Promise<unknown>;
  load(file: ArrayBuffer): Promise<PptxDocumentModel>;
  renderSingleSlide(slideIndex: number): void;
  destroy(): void;
}

export declare function init(dom: HTMLElement, options: PptxPreviewerOptions): PptxPreviewerInstance;
