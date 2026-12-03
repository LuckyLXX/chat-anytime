import { randomUUID } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";

/**
 * SSH 主机指纹库（TOFU：首次连接记录，之后变更即拒绝，防中间人）。
 * `userData/pidesktop-ssh-known-hosts.json`：`{ version: 1, hosts: { "<host>:<port>": "SHA256:..." } }`
 * （读取时向后兼容顶层扁平 map），原子 tmp+rename。宽容读：损坏文件按空库处理
 * （代价只是重新确认一次指纹，不会锁死用户）。
 */

export type KnownHosts = Record<string, string>;

export function knownHostKey(host: string, port: number): string {
  return `${host.toLowerCase()}:${port}`;
}

export interface SshKnownHostsStore {
  /** 已知指纹；未知返回 undefined。 */
  get(host: string, port: number): string | undefined;
  /** 记录指纹（TOFU 首次确认后调用）。 */
  put(host: string, port: number, fingerprint: string): void;
  /** 移除指定主机的已记录指纹（服务器重装/换 key 后重置）；返回是否存在。 */
  remove(host: string, port: number): boolean;
  /** 列出全部已记录指纹的副本。 */
  list(): KnownHosts;
}

export function createSshKnownHostsStore(filePath: string): SshKnownHostsStore {
  const read = (): KnownHosts => {
    try {
      if (!existsSync(filePath)) return {};
      const parsed = JSON.parse(readFileSync(filePath, "utf8")) as unknown;
      if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return {};
      const record = parsed as Record<string, unknown>;
      // 写盘格式为 `{ version: 1, hosts: { "host:port": "SHA256:..." } }`；
      // 若顶层含对象型 hosts 字段则优先读之，同时向后兼容顶层扁平 map。
      const source =
        record.hosts && typeof record.hosts === "object" && !Array.isArray(record.hosts)
          ? (record.hosts as Record<string, unknown>)
          : record;
      const result: KnownHosts = {};
      for (const [key, value] of Object.entries(source)) {
        if (typeof value === "string" && value.trim()) result[key] = value.trim();
      }
      return result;
    } catch {
      return {};
    }
  };

  const persist = (hosts: KnownHosts): void => {
    mkdirSync(dirname(filePath), { recursive: true });
    const tmp = `${filePath}.${process.pid}.${randomUUID().slice(0, 8)}.tmp`;
    writeFileSync(tmp, JSON.stringify({ version: 1, hosts }, null, 2), "utf8");
    renameSync(tmp, filePath);
  };

  let cache: KnownHosts | undefined;

  return {
    get(host: string, port: number): string | undefined {
      cache ??= read();
      return cache[knownHostKey(host, port)];
    },
    put(host: string, port: number, fingerprint: string): void {
      cache ??= read();
      cache[knownHostKey(host, port)] = fingerprint;
      persist(cache);
    },
    remove(host: string, port: number): boolean {
      cache ??= read();
      const key = knownHostKey(host, port);
      if (!(key in cache)) return false;
      delete cache[key];
      persist(cache);
      return true;
    },
    list(): KnownHosts {
      cache ??= read();
      return { ...cache };
    }
  };
}
