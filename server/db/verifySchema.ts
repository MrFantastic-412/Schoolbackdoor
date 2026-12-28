import type { DatabaseSync } from 'node:sqlite';

export interface ExpectedForeignKey {
  table: string;
  from: string;
  toTable: string;
  toColumn: string;
  onDelete?: string;
}

export interface SchemaVerificationReport {
  ok: boolean;
  foreignKeysEnabled: boolean;
  journalMode: string;
  totalTables: number;
  totalIndexes: number;
  missingTables: string[];
  missingColumns: Array<{ table: string; column: string }>;
  missingIndexes: string[];
  missingForeignKeys: ExpectedForeignKey[];
  foreignKeyViolationsCount: number;
  foreignKeyViolationTables: string[];
}

export const EXPECTED_TABLES = [
  'account_lockouts',
  'admin_audit_logs',
  'advertisements',
  'announcements',
  'appeals',
  'background_jobs_log',
  'backup_snapshots',
  'bot_challenges',
  'chat_participants',
  'chats',
  'comments',
  'communities',
  'community_memberships',
  'deletion_tombstones',
  'job_locks',
  'landmarks',
  'likes',
  'location_search_history',
  'login_attempts',
  'media_assets',
  'message_reactions',
  'messages',
  'moderator_permissions',
  'notifications',
  'password_resets',
  'payment_audit_logs',
  'payments',
  'platform_features',
  'poll_votes',
  'post_reposts',
  'post_shares',
  'post_views',
  'posts',
  'recovery_codes',
  'registration_idempotency',
  'reports',
  'retained_accounting_records',
  'saved_locations',
  'saved_posts',
  'security_events',
  'sessions',
  'storage_snapshots',
  'subscriptions',
  'user_blocks',
  'user_connections',
  'user_deletion_requests',
  'user_presence',
  'user_presence_clients',
  'user_profiles',
  'user_warnings',
  'users',
  'website_settings',
] as const;

export const EXPECTED_MIGRATED_COLUMNS: Record<string, readonly string[]> = {
  users: [
    'id',
    'matric_number',
    'email',
    'username',
    'password_hash',
    'role',
    'status',
    'is_verified',
    'last_active_at',
    'mfa_enabled',
    'mfa_secret',
    'account_restricted_until',
    'warnings_count',
    'accepted_terms_at',
    'accepted_terms_version',
    'last_reauthenticated_at',
    'recovery_codes_generated_at',
    'recovery_codes_remaining',
  ],
  user_profiles: [
    'id',
    'user_id',
    'handle',
    'avatar_url',
    'avatar_thumb_url',
    'is_private',
    'allow_anonymous_posts',
    'show_online_status',
    'location_sharing_enabled',
    'preferred_location_area',
  ],
  sessions: [
    'token',
    'id',
    'user_id',
    'device_name',
    'device_type',
    'last_active_at',
    'refresh_token_hash',
    'refresh_expires_at',
    'max_expires_at',
    'revoked_at',
    'revoked_reason',
    'is_suspicious',
    'auth_method',
    'session_scope',
    'expires_at',
  ],
  posts: [
    'id',
    'author_id',
    'community_id',
    'is_announcement',
    'announcement_urgency',
    'poll_json',
    'views_count',
    'shares_count',
    'area_key',
    'is_featured',
    'is_admin_post',
    'distribution_scope',
    'deleted_at',
  ],
  comments: ['id', 'post_id', 'author_id', 'parent_comment_id', 'images_json', 'edited_at', 'deleted_at'],
  messages: ['id', 'chat_id', 'sender_id', 'client_id', 'reply_to_message_id', 'edited_at', 'read_at', 'deleted_at'],
  message_reactions: ['id', 'message_id', 'chat_id', 'user_id', 'emoji', 'created_at'],
  communities: ['id', 'acronym', 'creator_id', 'chat_id', 'settings_json', 'rules'],
  subscriptions: ['id', 'user_id', 'payment_reference', 'renewal_status', 'channel'],
  payments: ['id', 'user_id', 'subscription_id', 'reference', 'status', 'channel', 'provider_ref', 'submitted_reference', 'sending_bank_code'],
  notifications: ['id', 'user_id', 'type', 'source_ref', 'is_read'],
  reports: ['id', 'reporter_id', 'assigned_to', 'escalated_to_admin', 'priority', 'action_taken'],
  password_resets: ['id', 'user_id', 'reset_code', 'reset_code_hash', 'failed_attempts'],
  moderator_permissions: ['user_id', 'assigned_by', 'can_manage_groups'],
};

export const EXPECTED_INDEXES = [
  'idx_account_lockouts_user',
  'idx_accounting_retention',
  'idx_admin_audit_created',
  'idx_admin_audit_target',
  'idx_ads_status_placement',
  'idx_announcements_created',
  'idx_announcements_urgency',
  'idx_appeals_status',
  'idx_appeals_user',
  'idx_appeals_user_status',
  'idx_audit_admin',
  'idx_blocks_blocked',
  'idx_blocks_blocker',
  'idx_bot_challenges_expires',
  'idx_chat_part_chat',
  'idx_chat_part_user',
  'idx_chats_last_msg',
  'idx_comm_members_comm',
  'idx_comm_members_user',
  'idx_comments_author_active',
  'idx_comments_author_created',
  'idx_comments_deleted_at',
  'idx_comments_parent',
  'idx_comments_parent_active',
  'idx_comments_post',
  'idx_comments_post_active',
  'idx_comments_post_author_created',
  'idx_comments_post_created',
  'idx_communities_cat',
  'idx_communities_chat',
  'idx_communities_creator',
  'idx_connections_follower',
  'idx_connections_following',
  'idx_deletion_requests_status',
  'idx_deletion_requests_user',
  'idx_job_locks_expires',
  'idx_jobs_name_status',
  'idx_jobs_started',
  'idx_landmarks_cat',
  'idx_landmarks_offcampus',
  'idx_landmarks_zone',
  'idx_likes_post',
  'idx_likes_post_created',
  'idx_likes_user',
  'idx_loc_history_user_recent',
  'idx_login_attempts_attempted',
  'idx_login_attempts_ip_lookup',
  'idx_login_attempts_lookup',
  'idx_media_assets_context_created',
  'idx_media_assets_deleted',
  'idx_media_assets_owner',
  'idx_media_assets_thumb',
  'idx_message_reactions_chat',
  'idx_message_reactions_msg',
  'idx_messages_chat',
  'idx_messages_chat_active',
  'idx_messages_chat_created',
  'idx_messages_chat_read',
  'idx_messages_client_id',
  'idx_messages_deleted_at',
  'idx_messages_expiry',
  'idx_messages_reply_to',
  'idx_messages_sender',
  'idx_notifications_created',
  'idx_notifications_source_ref',
  'idx_notifications_user',
  'idx_notifications_user_read_created',
  'idx_password_resets_code',
  'idx_password_resets_hash',
  'idx_payment_audit_payment',
  'idx_payments_bank_date',
  'idx_payments_ref',
  'idx_payments_status',
  'idx_payments_unique_provider_ref',
  'idx_payments_user',
  'idx_poll_votes_post',
  'idx_poll_votes_user',
  'idx_post_shares_post_created',
  'idx_post_views_post_created',
  'idx_post_views_viewer',
  'idx_posts_active_feed',
  'idx_posts_announcement',
  'idx_posts_area_created',
  'idx_posts_author',
  'idx_posts_author_active',
  'idx_posts_author_created',
  'idx_posts_community',
  'idx_posts_community_active',
  'idx_posts_community_feed',
  'idx_posts_created',
  'idx_posts_deleted_at',
  'idx_posts_expiry',
  'idx_posts_feed_order',
  'idx_posts_school_created',
  'idx_presence_clients_expires',
  'idx_presence_clients_user',
  'idx_presence_expires',
  'idx_profiles_dept',
  'idx_profiles_handle',
  'idx_profiles_handle_lower',
  'idx_recovery_codes_active',
  'idx_recovery_codes_hash',
  'idx_reports_assigned',
  'idx_reports_escalated',
  'idx_reports_reporter',
  'idx_reports_status',
  'idx_reports_status_created',
  'idx_reports_target',
  'idx_reposts_post',
  'idx_reposts_post_created',
  'idx_reposts_user',
  'idx_saved_locations_user_pinned',
  'idx_saved_locations_user_used',
  'idx_saved_posts_post',
  'idx_saved_posts_user_created',
  'idx_security_events_created',
  'idx_security_events_type',
  'idx_security_events_user',
  'idx_sessions_active_lookup',
  'idx_sessions_expires',
  'idx_sessions_id',
  'idx_sessions_id_unique',
  'idx_sessions_refresh_hash',
  'idx_sessions_refresh_unique',
  'idx_sessions_scope',
  'idx_sessions_user',
  'idx_storage_snapshots_recorded',
  'idx_sub_user',
  'idx_subscriptions_user_created',
  'idx_tombstones_hash',
  'idx_users_created_at',
  'idx_users_email_lower',
  'idx_users_last_active',
  'idx_users_matric',
  'idx_users_role',
  'idx_users_username_lower',
  'idx_warnings_user',
] as const;

export const EXPECTED_FOREIGN_KEYS: readonly ExpectedForeignKey[] = [
  { table: 'account_lockouts', from: 'user_id', toTable: 'users', toColumn: 'id', onDelete: 'CASCADE' },
  { table: 'admin_audit_logs', from: 'admin_id', toTable: 'users', toColumn: 'id', onDelete: 'CASCADE' },
  { table: 'announcements', from: 'created_by', toTable: 'users', toColumn: 'id', onDelete: 'RESTRICT' },
  { table: 'appeals', from: 'user_id', toTable: 'users', toColumn: 'id', onDelete: 'CASCADE' },
  { table: 'chat_participants', from: 'chat_id', toTable: 'chats', toColumn: 'id', onDelete: 'CASCADE' },
  { table: 'chat_participants', from: 'user_id', toTable: 'users', toColumn: 'id', onDelete: 'CASCADE' },
  { table: 'comments', from: 'post_id', toTable: 'posts', toColumn: 'id', onDelete: 'CASCADE' },
  { table: 'comments', from: 'author_id', toTable: 'users', toColumn: 'id', onDelete: 'CASCADE' },
  { table: 'community_memberships', from: 'community_id', toTable: 'communities', toColumn: 'id', onDelete: 'CASCADE' },
  { table: 'community_memberships', from: 'user_id', toTable: 'users', toColumn: 'id', onDelete: 'CASCADE' },
  { table: 'likes', from: 'post_id', toTable: 'posts', toColumn: 'id', onDelete: 'CASCADE' },
  { table: 'likes', from: 'user_id', toTable: 'users', toColumn: 'id', onDelete: 'CASCADE' },
  { table: 'location_search_history', from: 'user_id', toTable: 'users', toColumn: 'id', onDelete: 'CASCADE' },
  { table: 'media_assets', from: 'owner_id', toTable: 'users', toColumn: 'id', onDelete: 'SET NULL' },
  { table: 'messages', from: 'chat_id', toTable: 'chats', toColumn: 'id', onDelete: 'CASCADE' },
  { table: 'messages', from: 'sender_id', toTable: 'users', toColumn: 'id', onDelete: 'CASCADE' },
  { table: 'moderator_permissions', from: 'user_id', toTable: 'users', toColumn: 'id', onDelete: 'CASCADE' },
  { table: 'notifications', from: 'user_id', toTable: 'users', toColumn: 'id', onDelete: 'CASCADE' },
  { table: 'password_resets', from: 'user_id', toTable: 'users', toColumn: 'id', onDelete: 'CASCADE' },
  { table: 'payments', from: 'user_id', toTable: 'users', toColumn: 'id', onDelete: 'CASCADE' },
  { table: 'payments', from: 'subscription_id', toTable: 'subscriptions', toColumn: 'id', onDelete: 'SET NULL' },
  { table: 'poll_votes', from: 'post_id', toTable: 'posts', toColumn: 'id', onDelete: 'CASCADE' },
  { table: 'poll_votes', from: 'user_id', toTable: 'users', toColumn: 'id', onDelete: 'CASCADE' },
  { table: 'post_reposts', from: 'post_id', toTable: 'posts', toColumn: 'id', onDelete: 'CASCADE' },
  { table: 'post_reposts', from: 'user_id', toTable: 'users', toColumn: 'id', onDelete: 'CASCADE' },
  { table: 'post_shares', from: 'post_id', toTable: 'posts', toColumn: 'id', onDelete: 'CASCADE' },
  { table: 'post_views', from: 'post_id', toTable: 'posts', toColumn: 'id', onDelete: 'CASCADE' },
  { table: 'posts', from: 'author_id', toTable: 'users', toColumn: 'id', onDelete: 'CASCADE' },
  { table: 'recovery_codes', from: 'user_id', toTable: 'users', toColumn: 'id', onDelete: 'CASCADE' },
  { table: 'registration_idempotency', from: 'user_id', toTable: 'users', toColumn: 'id', onDelete: 'CASCADE' },
  { table: 'reports', from: 'reporter_id', toTable: 'users', toColumn: 'id', onDelete: 'CASCADE' },
  { table: 'reports', from: 'reviewed_by', toTable: 'users', toColumn: 'id', onDelete: 'SET NULL' },
  { table: 'saved_locations', from: 'user_id', toTable: 'users', toColumn: 'id', onDelete: 'CASCADE' },
  { table: 'saved_posts', from: 'post_id', toTable: 'posts', toColumn: 'id', onDelete: 'CASCADE' },
  { table: 'saved_posts', from: 'user_id', toTable: 'users', toColumn: 'id', onDelete: 'CASCADE' },
  { table: 'security_events', from: 'user_id', toTable: 'users', toColumn: 'id', onDelete: 'SET NULL' },
  { table: 'sessions', from: 'user_id', toTable: 'users', toColumn: 'id', onDelete: 'CASCADE' },
  { table: 'subscriptions', from: 'user_id', toTable: 'users', toColumn: 'id', onDelete: 'CASCADE' },
  { table: 'user_blocks', from: 'blocker_id', toTable: 'users', toColumn: 'id', onDelete: 'CASCADE' },
  { table: 'user_blocks', from: 'blocked_id', toTable: 'users', toColumn: 'id', onDelete: 'CASCADE' },
  { table: 'user_connections', from: 'follower_id', toTable: 'users', toColumn: 'id', onDelete: 'CASCADE' },
  { table: 'user_connections', from: 'following_id', toTable: 'users', toColumn: 'id', onDelete: 'CASCADE' },
  { table: 'user_presence', from: 'user_id', toTable: 'users', toColumn: 'id', onDelete: 'CASCADE' },
  { table: 'user_presence_clients', from: 'user_id', toTable: 'users', toColumn: 'id', onDelete: 'CASCADE' },
  { table: 'user_profiles', from: 'user_id', toTable: 'users', toColumn: 'id', onDelete: 'CASCADE' },
  { table: 'user_warnings', from: 'user_id', toTable: 'users', toColumn: 'id', onDelete: 'CASCADE' },
];

export function verifyDatabaseSchema(
  conn: DatabaseSync,
  options: { includeForeignKeyScan?: boolean } = {}
): SchemaVerificationReport {
  const fkRow = conn.prepare('PRAGMA foreign_keys').get() as { foreign_keys?: number } | undefined;
  const foreignKeysEnabled = fkRow?.foreign_keys === 1;

  const jmRow = conn.prepare('PRAGMA journal_mode').get() as { journal_mode?: string } | undefined;
  const journalMode = String(jmRow?.journal_mode || 'unknown').toLowerCase();

  const existingTables = new Set(
    (
      conn
        .prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%'")
        .all() as Array<{ name: string }>
    ).map((r) => r.name)
  );

  const existingIndexes = new Set(
    (
      conn
        .prepare("SELECT name FROM sqlite_master WHERE type = 'index' AND sql IS NOT NULL")
        .all() as Array<{ name: string }>
    ).map((r) => r.name)
  );

  const missingTables = EXPECTED_TABLES.filter((t) => !existingTables.has(t));
  const missingIndexes = EXPECTED_INDEXES.filter((idx) => !existingIndexes.has(idx));

  const missingColumns: Array<{ table: string; column: string }> = [];
  for (const [table, cols] of Object.entries(EXPECTED_MIGRATED_COLUMNS)) {
    if (!existingTables.has(table)) continue;
    const actualCols = new Set(
      (conn.prepare(`PRAGMA table_info("${table}")`).all() as Array<{ name: string }>).map((c) => c.name)
    );
    for (const col of cols) {
      if (!actualCols.has(col)) {
        missingColumns.push({ table, column: col });
      }
    }
  }

  const fkCache = new Map<
    string,
    Array<{ table: string; from: string; to: string; on_delete: string }>
  >();
  const missingForeignKeys: ExpectedForeignKey[] = [];
  for (const expectedFk of EXPECTED_FOREIGN_KEYS) {
    if (!existingTables.has(expectedFk.table)) {
      missingForeignKeys.push(expectedFk);
      continue;
    }
    let tableFks = fkCache.get(expectedFk.table);
    if (!tableFks) {
      tableFks = conn
        .prepare(`PRAGMA foreign_key_list("${expectedFk.table}")`)
        .all() as Array<{ table: string; from: string; to: string; on_delete: string }>;
      fkCache.set(expectedFk.table, tableFks);
    }
    const matched = tableFks.some(
      (fk) =>
        fk.from === expectedFk.from &&
        fk.table === expectedFk.toTable &&
        fk.to === expectedFk.toColumn &&
        (!expectedFk.onDelete || fk.on_delete.toUpperCase() === expectedFk.onDelete.toUpperCase())
    );
    if (!matched) {
      missingForeignKeys.push(expectedFk);
    }
  }

  let foreignKeyViolationsCount = 0;
  const violationTableSet = new Set<string>();
  if (options.includeForeignKeyScan !== false && missingTables.length === 0) {
    const violations = conn.prepare('PRAGMA foreign_key_check').all() as Array<{ table: string }>;
    foreignKeyViolationsCount = violations.length;
    for (const v of violations) {
      if (v.table) violationTableSet.add(v.table);
    }
  }

  const ok =
    foreignKeysEnabled &&
    missingTables.length === 0 &&
    missingColumns.length === 0 &&
    missingIndexes.length === 0 &&
    missingForeignKeys.length === 0 &&
    foreignKeyViolationsCount === 0;

  return {
    ok,
    foreignKeysEnabled,
    journalMode,
    totalTables: existingTables.size,
    totalIndexes: existingIndexes.size,
    missingTables,
    missingColumns,
    missingIndexes,
    missingForeignKeys,
    foreignKeyViolationsCount,
    foreignKeyViolationTables: Array.from(violationTableSet).sort(),
  };
}
