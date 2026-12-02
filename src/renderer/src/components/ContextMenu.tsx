import { ChevronRight } from "lucide-react";
import { useEffect, useState, type ReactNode } from "react";
import { useOverlayLayer } from "../lib/overlay-layers";

export interface ContextMenuItem {
  /** 可选唯一键（缺省使用 label 或索引）。 */
  key?: string;
  /** 分隔线项：设为 true 时仅渲染水平分隔线。 */
  divider?: boolean;
  label?: string;
  /** 左侧图标：ReactNode 或 data:image/* 图标 URL。 */
  icon?: ReactNode | string;
  /** 标签旁的简短标记（如「默认」）。 */
  badge?: string;
  /** 右侧快捷键提示（如 Ctrl+C）：只做展示，不参与点击。 */
  hint?: string;
  danger?: boolean;
  /** 置灰不可点（如分屏格满时的「分屏到右侧」）。 */
  disabled?: boolean;
  /** 二级子菜单（悬停展开，自动检测视口防溢出）。 */
  children?: ContextMenuItem[];
  onClick?(): void;
}

interface ContextMenuProps {
  x: number;
  y: number;
  items: ContextMenuItem[];
  onClose(): void;
}

function renderItemIcon(icon: ReactNode | string | undefined): ReactNode {
  if (!icon) return null;
  if (typeof icon === "string") {
    return <img className="context-menu-app-icon" src={icon} alt="" aria-hidden="true" />;
  }
  return <span className="context-menu-icon" aria-hidden="true">{icon}</span>;
}

function estimateMenuHeight(items: ContextMenuItem[]): number {
  let height = 12;
  for (const item of items) height += item.divider ? 9 : 32;
  return height;
}

export function ContextMenu({ x, y, items, onClose }: ContextMenuProps): ReactNode {
  // 右键菜单的遮罩是整窗透明的（pointer-events 拦全局）：它一旦打开，原生浏览器视图
  // 也必须让位，否则菜单/“点空白关闭”在预览面板那一侧会被 WebContentsView 吃掉。
  useOverlayLayer(true);
  const [openSubmenuKey, setOpenSubmenuKey] = useState<string | null>(null);

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent): void => {
      if (event.key === "Escape") {
        event.preventDefault();
        onClose();
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [onClose]);

  const menuWidth = 220;
  const menuHeight = estimateMenuHeight(items);
  const left = Math.max(8, Math.min(x, window.innerWidth - menuWidth - 8));
  const top = Math.max(8, Math.min(y, window.innerHeight - menuHeight - 8));
  const openSubmenuLeft = left + menuWidth + 210 > window.innerWidth;

  return (
    <div className="context-menu-overlay" onClick={onClose} onContextMenu={(event) => { event.preventDefault(); onClose(); }}>
      <div
        className="context-menu"
        data-surface="context-menu"
        style={{ left, top }}
        role="menu"
        onClick={(event) => event.stopPropagation()}
      >
        {items.map((item, index) => {
          const itemKey = item.key ?? (item.divider ? `divider-${index}` : `${item.label ?? "item"}-${index}`);
          if (item.divider) {
            return <div key={itemKey} className="context-menu-divider" role="separator" />;
          }
          const hasChildren = Boolean(item.children && item.children.length > 0);
          const submenuOpen = hasChildren && openSubmenuKey === itemKey;
          return (
            <div
              key={itemKey}
              className={`context-menu-entry${hasChildren ? " has-submenu" : ""}`}
              onMouseEnter={() => setOpenSubmenuKey(hasChildren ? itemKey : null)}
            >
              <button
                type="button"
                className={`context-menu-item${item.danger ? " danger" : ""}${submenuOpen ? " submenu-open" : ""}`}
                role="menuitem"
                aria-disabled={item.disabled}
                aria-haspopup={hasChildren ? "menu" : undefined}
                aria-expanded={hasChildren ? submenuOpen : undefined}
                disabled={item.disabled}
                onClick={() => {
                  if (item.disabled) return;
                  if (hasChildren) {
                    setOpenSubmenuKey((current) => (current === itemKey ? null : itemKey));
                    return;
                  }
                  onClose();
                  item.onClick?.();
                }}
              >
                {renderItemIcon(item.icon)}
                <span className="context-menu-label">{item.label}</span>
                {item.badge && <span className="context-menu-badge">{item.badge}</span>}
                {item.hint && <span className="context-menu-hint">{item.hint}</span>}
                {hasChildren && <ChevronRight size={13} className="context-menu-chevron" aria-hidden="true" />}
              </button>
              {submenuOpen && item.children && (
                <div
                  className={`context-menu context-submenu${openSubmenuLeft ? " flip-left" : ""}`}
                  data-surface="context-menu"
                  role="menu"
                >
                  {item.children.map((child, childIndex) => {
                    const childKey = child.key ?? (child.divider ? `sub-divider-${childIndex}` : `${child.label ?? "sub"}-${childIndex}`);
                    if (child.divider) {
                      return <div key={childKey} className="context-menu-divider" role="separator" />;
                    }
                    return (
                      <button
                        key={childKey}
                        type="button"
                        className={`context-menu-item${child.danger ? " danger" : ""}`}
                        role="menuitem"
                        aria-disabled={child.disabled}
                        disabled={child.disabled}
                        onClick={() => {
                          if (child.disabled) return;
                          onClose();
                          child.onClick?.();
                        }}
                      >
                        {renderItemIcon(child.icon)}
                        <span className="context-menu-label">{child.label}</span>
                        {child.badge && <span className="context-menu-badge">{child.badge}</span>}
                        {child.hint && <span className="context-menu-hint">{child.hint}</span>}
                      </button>
                    );
                  })}
                </div>
              )}
            </div>
          );
        })}
      </div>
    </div>
  );
}
