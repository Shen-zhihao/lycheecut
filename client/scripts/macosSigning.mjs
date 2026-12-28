// Mac 内测包固定开发团队和指定要求，允许同一开发身份续签。
import { execFileSync, spawnSync } from 'node:child_process';
import { createHash, X509Certificate } from 'node:crypto';

export const appIdentifier = 'com.likeai.lycheecut';
const development = {
  identifier: appIdentifier,
  team: 'G2N96K5QZD',
  subjectDigest: 'efe8a5146531c689d44ee054a796f403c046d12df4da686e1eb39744fa1a4bab',
  requirementDigest: '24cf406b794716d273b8b4abf497066fb4a7a53d9d702c64bced2e76dd2dd63e',
};

function digest(value) {
  return createHash('sha256').update(value).digest('hex');
}

export function selectDevelopmentIdentity(certificates, policy, now) {
  const candidates = certificates.filter(
    (item) =>
      item.team === policy.team &&
      item.subjectDigest === policy.subjectDigest &&
      item.expires > now &&
      /^[A-F0-9]{40}$/.test(item.id)
  );
  const selected = candidates.sort((left, right) => right.expires - left.expires)[0];
  if (!selected) throw Error('找不到可用的 LycheeCut Mac 开发签名身份，请检查证书及私钥。已停止打包。');
  return selected.id;
}

export function checkMacIdentity(actual, policy) {
  if (
    actual.team !== policy.team ||
    actual.identifier !== policy.identifier ||
    !actual.requirementDigest ||
    actual.requirementDigest !== policy.requirementDigest
  ) {
    throw Error('应用签名身份与钥匙串授权基线不一致，请核对团队、应用标识和指定要求。');
  }
}

export function developmentIdentity() {
  const identities = execFileSync('/usr/bin/security', ['find-identity', '-v', '-p', 'codesigning'], {
    encoding: 'utf8',
  });
  const valid = new Set(
    Array.from(identities.matchAll(/^\s*\d+\)\s+([A-F0-9]{40})\s+"/gm), (match) => match[1])
  );
  const pem = execFileSync(
    '/usr/bin/security',
    ['find-certificate', '-a', '-c', 'Apple Development:', '-p'],
    { encoding: 'utf8' }
  );
  const certificates = Array.from(
    pem.matchAll(/-----BEGIN CERTIFICATE-----[\s\S]*?-----END CERTIFICATE-----/g),
    (match) => {
      const cert = new X509Certificate(match[0]);
      return {
        id: cert.fingerprint.replaceAll(':', ''),
        team: cert.subject.match(/^OU=(.+)$/m)?.[1],
        subjectDigest: digest(cert.subject.match(/^CN=(.+)$/m)?.[1] ?? ''),
        expires: cert.validToDate.getTime(),
      };
    }
  );
  return selectDevelopmentIdentity(
    certificates.filter((item) => valid.has(item.id)),
    development,
    Date.now()
  );
}

// 先核对新应用的指定标识，再按原签名基线比对其余所有要求，避免混用旧应用的签名。
export function developmentRequirementDigest(requirement) {
  const prefix = `designated => identifier "${appIdentifier}" and `;
  if (!requirement?.startsWith(prefix)) throw Error('开发签名中的应用标识与 LycheeCut 不一致。');
  return digest('designated => identifier "com.likeai.talk" and ' + requirement.slice(prefix.length));
}

export function verifyDevelopmentApp(app) {
  execFileSync('/usr/bin/codesign', ['--verify', '--strict', app]);
  const result = spawnSync('/usr/bin/codesign', ['--display', '--verbose=2', '-r-', app], {
    encoding: 'utf8',
  });
  if (result.status !== 0) throw Error('无法读取应用签名。');
  const report = [result.stdout, result.stderr].join('\n');
  const requirement = report.match(/^designated => .+$/m)?.[0];
  const actual = {
    identifier: report.match(/^Identifier=(.+)$/m)?.[1],
    team: report.match(/^TeamIdentifier=(.+)$/m)?.[1],
    requirementDigest: developmentRequirementDigest(requirement),
  };
  checkMacIdentity(actual, development);
  return actual;
}
