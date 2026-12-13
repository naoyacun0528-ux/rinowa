export type CallChat = {
  id: string;
  members: string[];
  type: string;
  accepted: string[];
};
export type Call = {
  id: string;
  chat: CallChat;
  callerId: string;
  kind: string;
  state: string;
  startedAt: number;
};
