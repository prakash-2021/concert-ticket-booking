const STORAGE_KEY = 'ticketing.userId';

function newUserId(): string {
  return `user-${crypto.randomUUID().slice(0, 8)}`;
}

export function loadUserId(): string {
  const existing = localStorage.getItem(STORAGE_KEY);
  if (existing) return existing;
  return switchUser();
}

export function switchUser(): string {
  const id = newUserId();
  localStorage.setItem(STORAGE_KEY, id);
  return id;
}
