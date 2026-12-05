import type { AppearanceSettings } from "../../../shared/protocol.js";

/**
 * 「已落盘外观」持有者（2026-12-05）。
 *
 * 背景：外观页的滑块 / 主题切换是**即时生效的草稿**——它们直接写 store，等用户点
 * 「保存外观设置」才走 `appearance.save` 落盘。而 `settings.save` 的载荷里**带着整包
 * appearance**，于是设置弹窗开着时任何一次无关保存（命令面板切访问模式、输入框切访问
 * 模式）都会把未提交的外观草稿顺手写进 `settings.json`；之后点「取消」只回滚内存，磁盘
 * 上已经是草稿——重启后「取消掉的改动又回来了」。
 *
 * 这个模块把两份状态分开：弹窗打开期间持有「已落盘外观」（最后一次真正落盘的那份），
 * 弹窗外的保存路径只提交它，主进程回推的权威设置也不覆盖弹窗里的草稿。
 *
 * 弹窗关闭后不持有任何状态（`undefined`）：那时 store 就是磁盘，直接用它。
 */
let committed: AppearanceSettings | undefined;

/** 设置弹窗挂载：记下此刻（= 磁盘上）的外观作为「已落盘外观」。 */
export function openAppearanceCommit(appearance: AppearanceSettings): void {
  committed = structuredClone(appearance);
}

/** 外观真的落盘了（外观页保存 / 通用页整包保存 / 命令面板切主题）：推进「已落盘外观」。 */
export function updateAppearanceCommit(appearance: AppearanceSettings): void {
  if (!committed) return;
  committed = structuredClone(appearance);
}

/** 设置弹窗卸载：不再持有，弹窗外的保存路径回到「store 就是磁盘」。 */
export function closeAppearanceCommit(): void {
  committed = undefined;
}

/** 弹窗打开期间返回「已落盘外观」的副本；弹窗关闭时返回 undefined。 */
export function committedAppearance(): AppearanceSettings | undefined {
  return committed ? structuredClone(committed) : undefined;
}

/** 弹窗是否打开（持有已落盘外观）。 */
export function appearanceCommitOpen(): boolean {
  return committed !== undefined;
}
