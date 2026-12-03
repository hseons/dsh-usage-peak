// 判定逻辑从 check-catalog.mjs 里剥出来，纯函数、不发网络请求，便于用固定时间戳做测试。
//
// 三种落后原因必须分开说，否则每次看到「落后」都得人工猜：
//   synced       目录版本 == npm latest
//   not-yet-probed  上游最后一次成功的全量 probe 早于本版本发布，等下一次日调度即可
//   probe-missed    发版后上游已经成功跑过 probe，目录里仍是旧版本 → 上游 probe 对本包报错，去查日志
//   unknown-probe   拿不到上游调度时间（API 限流/网络），不下结论，只提示

const MINUTE = 60_000;

export function classify({ npmLatest, catalogVersion, publishAt, lastProbeAt }) {
  if (!npmLatest) return { state: 'no-npm-latest', synced: false };
  if (!catalogVersion) return { state: 'no-catalog-version', synced: false };
  if (catalogVersion === npmLatest) return { state: 'synced', synced: true };

  const published = publishAt ? Date.parse(publishAt) : NaN;
  const probed = lastProbeAt ? Date.parse(lastProbeAt) : NaN;

  if (!Number.isFinite(published)) return { state: 'unknown-publish-time', synced: false };
  if (!Number.isFinite(probed)) return { state: 'unknown-probe', synced: false };

  // probe 只会在启动后抓 npm，发布之后才启动的那次才有机会看到新版本。
  if (probed < published) {
    return {
      state: 'not-yet-probed',
      synced: false,
      waitMinutes: Math.round((published - probed) / MINUTE),
    };
  }
  return { state: 'probe-missed', synced: false, probeLagMinutes: Math.round((probed - published) / MINUTE) };
}

export function report(result, { npmLatest, catalogVersion, catalogUpdated, publishAt, lastProbeAt }) {
  const lines = [];
  const at = (iso) => (iso ? new Date(iso).toISOString().replace('.000Z', 'Z') : 'unknown');
  lines.push(`npm latest      : ${npmLatest || 'unknown'}${publishAt ? `  (published ${at(publishAt)})` : ''}`);
  lines.push(`catalog version : ${catalogVersion || 'unknown'}`);
  lines.push(`catalog updated : ${catalogUpdated || 'unknown'}`);
  // 已同步时脚本根本不查上游调度，别印一个会被误读成失败的 unknown。
  lines.push(
    result.state === 'synced'
      ? 'last probe run  : skipped（已同步，不需要）'
      : `last probe run  : ${at(lastProbeAt)}`,
  );

  switch (result.state) {
    case 'synced':
      lines.push('OK：市场目录已同步');
      break;
    case 'not-yet-probed':
      lines.push(
        `落后：目录还停在 ${catalogVersion}，但上游最后一次成功的全量 probe 比 ${npmLatest} 发布早 ${result.waitMinutes} 分钟，`,
      );
      lines.push('说明发版后还没轮到 probe。等下一次日调度（每天 02:23 UTC / 北京 10:23）后再抓，不是发布链路问题。');
      break;
    case 'probe-missed':
      lines.push(
        `落后且可疑：${npmLatest} 发布后上游已经成功跑过一次 probe（晚 ${result.probeLagMinutes} 分钟），目录仍是 ${catalogVersion}。`,
      );
      lines.push('去 upstream awesome-dsh-plugin 看那次 build-site 的日志，检查本包被 probe 报错的原因（tarball 字段 / exports 形状）。');
      break;
    case 'unknown-probe':
      lines.push(`落后：目录还停在 ${catalogVersion}。`);
      lines.push('拿不到上游 build-site 的调度时间（GitHub API 限流或网络），无法判断上游是否已经覆盖本版本；下次再跑一次即可。');
      break;
    case 'unknown-publish-time':
      lines.push(`落后：目录还停在 ${catalogVersion}。`);
      lines.push('registry 没给出本版本的发布时间，无法判断上游 probe 是否已覆盖；等下一次日调度后再抓。');
      break;
    default:
      lines.push(`落后：目录还停在 ${catalogVersion}。`);
  }
  return lines;
}
