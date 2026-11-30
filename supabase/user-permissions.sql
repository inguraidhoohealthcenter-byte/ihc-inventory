-- Access list per user account (which parts of the app a non-admin may see or change).
-- Accounts without a list keep the access of their old role until an administrator saves them.
alter table users add column if not exists permissions text[];
