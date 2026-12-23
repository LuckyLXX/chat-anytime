import { BarChart3, Globe2, Package, Server } from "lucide-react";
import { useMemo, type ReactNode } from "react";
import type { ResourceCatalog } from "../../shared/protocol";
import { IntranetSkillStoreSettings } from "./IntranetSkillStoreSettings";
import { SkillSettings } from "./ResourceSettings";
import { SkillStoreSettings } from "./SkillStoreSettings";
import type { SkillCenterSegment } from "./lib/settings-nav";
import { useDesktopStore } from "./store";

export interface SkillsCenterSettingsProps {
  resources: ResourceCatalog;
  segment: SkillCenterSegment;
  onSegmentChange(next: SkillCenterSegment): void;
  onInvokeSkill?(skillName: string, prompt?: string): void;
}

/**
 * 技能中心（方案 B 四分段）：
 * - 已安装：完整复用 SkillSettings 双栏（含 SKILL.md 与附件预览、升级条）
 * - 统计与健康度：全宽展示 SkillUsageBoard，点击任意 Skill 自动跳回「已安装」详情
 * - 公开商店：完整复用 SkillStoreSettings
 * - 内网商店：完整复用 IntranetSkillStoreSettings
 */
export function SkillsCenterSettings({
  resources,
  segment,
  onSegmentChange,
  onInvokeSkill
}: SkillsCenterSettingsProps): ReactNode {
  const skillUsage = useDesktopStore((state) => state.skillUsage);
  const publicStore = useDesktopStore((state) => state.skillStore);
  const intranetStore = useDesktopStore((state) => state.intranetStore);
  const intranetConfig = useDesktopStore((state) => state.intranetSource.config);

  const skillCount = (resources.allSkills ?? resources.skills).length;
  const dormantCount = skillUsage?.dormantSkillCount;

  const hasStoreUpdates = useMemo(() => {
    const check = (installs: typeof publicStore.installs, updates: typeof publicStore.updates): boolean => {
      if (!updates) return false;
      return installs.some((record) => {
        const update = updates[record.slug];
        return Boolean(update?.exists && update.version && update.version !== record.version);
      });
    };
    return check(publicStore.installs, publicStore.updates) || check(intranetStore.installs, intranetStore.updates);
  }, [publicStore.installs, publicStore.updates, intranetStore.installs, intranetStore.updates]);

  const intranetUpdateCount = useMemo(() => {
    const updates = intranetStore.updates;
    if (!updates) return 0;
    return intranetStore.installs.filter((record) => {
      const update = updates[record.slug];
      return Boolean(update?.exists && update.version && update.version !== record.version);
    }).length;
  }, [intranetStore.installs, intranetStore.updates]);

  const isLocalTab = segment === "installed" || segment === "health";

  return (
    <div className="skills-center-page">
      <div className="settings-subtabs" role="tablist" aria-label="技能中心分段">
        <button
          type="button"
          role="tab"
          aria-selected={segment === "installed"}
          className={`settings-subtab${segment === "installed" ? " active" : ""}`}
          onClick={() => onSegmentChange("installed")}
        >
          <Package size={13} />
          <span>已安装</span>
          <em className="settings-subtab-count">{skillCount}</em>
          {hasStoreUpdates && <i className="settings-subtab-dot warning" title="发现可更新技能" aria-label="发现可更新技能" />}
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={segment === "health"}
          className={`settings-subtab${segment === "health" ? " active" : ""}`}
          onClick={() => onSegmentChange("health")}
        >
          <BarChart3 size={13} />
          <span>统计与健康度</span>
          {dormantCount !== undefined && dormantCount > 0 && (
            <em className="settings-subtab-count warning">{dormantCount} 沉睡</em>
          )}
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={segment === "public"}
          className={`settings-subtab${segment === "public" ? " active" : ""}`}
          onClick={() => onSegmentChange("public")}
        >
          <Globe2 size={13} />
          <span>公开商店</span>
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={segment === "intranet"}
          className={`settings-subtab${segment === "intranet" ? " active" : ""}`}
          onClick={() => onSegmentChange("intranet")}
        >
          <Server size={13} />
          <span>内网商店</span>
          {intranetUpdateCount > 0 ? (
            <em className="settings-subtab-count warning">{intranetUpdateCount} 更新</em>
          ) : intranetConfig ? (
            <i className="settings-subtab-dot online" title="已连接内网源" aria-label="已连接内网源" />
          ) : null}
        </button>
      </div>

      <div className="skills-center-body">
        {isLocalTab ? (
          <SkillSettings
            resources={resources}
            controlledView={segment === "health" ? "overview" : "detail"}
            hideOverviewNav
            onViewModeChange={(mode) => onSegmentChange(mode === "overview" ? "health" : "installed")}
            onInvokeSkill={onInvokeSkill}
          />
        ) : segment === "public" ? (
          <SkillStoreSettings />
        ) : (
          <IntranetSkillStoreSettings />
        )}
      </div>
    </div>
  );
}
