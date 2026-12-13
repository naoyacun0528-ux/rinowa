import { useEffect, useState } from 'react';
import { X } from 'lucide-react';
import { doc, onSnapshot } from 'firebase/firestore';
import { db } from './firebase';
import { Avatar } from './Avatar';
import { Modal } from './Modal';

export function PeerProfile({ uid, name, onClose }: { uid: string; name: string; onClose: () => void }) {
  const [profile, setProfile] = useState({ displayName: name, statusMessage: '' });
  useEffect(() => onSnapshot(doc(db, 'users', uid), item => {
    const value = item.data(); setProfile({ displayName: value?.displayName || name, statusMessage: value?.statusMessage || '' });
  }, () => {}), [uid, name]);
  return <Modal title="プロフィール" className="peer-profile" onClose={onClose}>
    <header className="media-toolbar"><strong>プロフィール</strong><button className="icon-button" aria-label="プロフィールを閉じる" onClick={onClose}><X/></button></header>
    <div className="peer-profile-content"><Avatar uid={uid} name={profile.displayName}/><h2>{profile.displayName}</h2>{profile.statusMessage && <p>{profile.statusMessage}</p>}</div>
  </Modal>;
}
