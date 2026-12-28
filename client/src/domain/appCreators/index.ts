export interface AppCreator {
  creator_id: string;
  added_at?: string | null;
  label?: string | null;
  profile?: {
    nickname?: string | null;
    handle?: string | null;
    avatar_url?: string | null;
    profile_url?: string | null;
    follower_count?: number | null;
  } | null;
}

export function creatorName(creator: AppCreator): string {
  return creator.profile?.nickname?.trim() || creator.label?.trim() || creator.creator_id;
}

export function creatorEntry(input: string): { creatorID: string; profileURL?: string } {
  const text = input.trim();
  if (/^[A-Za-z0-9_-]{1,128}$/.test(text)) return { creatorID: text };
  let profile: URL;
  try {
    profile = new URL(text);
  } catch {
    throw Error('请填写完整的抖音主页链接或 sec_user_id。');
  }
  const match = /^\/user\/([A-Za-z0-9_-]{1,128})\/?$/.exec(profile.pathname);
  if (profile.protocol !== 'https:' || !['www.douyin.com', 'douyin.com'].includes(profile.host)
    || profile.username || profile.password || !match) {
    throw Error('请填写完整的 HTTPS 抖音达人主页链接或 sec_user_id。');
  }
  return { creatorID: match[1], profileURL: profile.origin + '/user/' + match[1] };
}
