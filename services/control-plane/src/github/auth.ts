import { createSign } from "node:crypto";

function base64url(value: string | Buffer): string {
  return Buffer.from(value).toString("base64url");
}

export function createAppJwt(appId: string, privateKey: string, nowSeconds = Math.floor(Date.now() / 1000)): string {
  const header = base64url(JSON.stringify({ alg: "RS256", typ: "JWT" }));
  const claims = base64url(JSON.stringify({ iat: nowSeconds - 60, exp: nowSeconds + 9 * 60, iss: appId }));
  const unsigned = `${header}.${claims}`;
  const signature = createSign("RSA-SHA256").update(unsigned).sign(privateKey.replace(/\\n/g, "\n"));
  return `${unsigned}.${base64url(signature)}`;
}

export class InstallationTokenProvider {
  appId: string;
  privateKey: string;
  cache = new Map<number, { token: string; expiresAt: number }>();
  repositoryInstallations = new Map<string, number>();

  constructor(appId = process.env.GITHUB_APP_ID ?? "", privateKey = process.env.GITHUB_PRIVATE_KEY ?? "") {
    this.appId = appId;
    this.privateKey = privateKey;
  }

  async installationFor(owner: string, repo: string): Promise<number> {
    const cached = this.repositoryInstallations.get(`${owner}/${repo}`);
    if (cached) return cached;
    if (!this.appId || !this.privateKey) throw new Error("GitHub App credentials are not configured");
    const response = await fetch(`https://api.github.com/repos/${owner}/${repo}/installation`, {
      headers: {
        authorization: `Bearer ${createAppJwt(this.appId, this.privateKey)}`,
        accept: "application/vnd.github+json",
        "x-github-api-version": "2022-11-28",
        "user-agent": "pr-3po/0.1",
      },
    });
    if (!response.ok) throw new Error(`GitHub repository installation ${response.status}: ${(await response.text()).slice(0, 300)}`);
    const payload = await response.json() as { id: number };
    this.repositoryInstallations.set(`${owner}/${repo}`, payload.id);
    return payload.id;
  }

  async get(installationId: number): Promise<string> {
    const cached = this.cache.get(installationId);
    if (cached && cached.expiresAt > Date.now() + 5 * 60_000) return cached.token;
    if (!this.appId || !this.privateKey) throw new Error("GitHub App credentials are not configured");
    const response = await fetch(`https://api.github.com/app/installations/${installationId}/access_tokens`, {
      method: "POST",
      headers: {
        authorization: `Bearer ${createAppJwt(this.appId, this.privateKey)}`,
        accept: "application/vnd.github+json",
        "x-github-api-version": "2022-11-28",
        "user-agent": "pr-3po/0.1",
      },
    });
    if (!response.ok) throw new Error(`GitHub installation token ${response.status}: ${(await response.text()).slice(0, 300)}`);
    const payload = await response.json() as { token: string; expires_at: string };
    this.cache.set(installationId, { token: payload.token, expiresAt: new Date(payload.expires_at).getTime() });
    return payload.token;
  }
}
