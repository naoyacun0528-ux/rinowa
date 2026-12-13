import { Users } from 'lucide-react';
import { ProfilePhoto } from './ProfilePhoto';

export function Avatar({ name, uid, group = false, onOpen }: { name: string; uid?: string; group?: boolean; onOpen?: () => void }) {
  const content = group ? <Users size={20}/> : <ProfilePhoto uid={uid} name={name}/>;
  return onOpen ? <button type="button" className="avatar avatar-button" aria-label={`${name}のプロフィール`} onClick={onOpen}>{content}</button> : <span className="avatar">{content}</span>;
}
