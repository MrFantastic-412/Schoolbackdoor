import React, { useEffect, useRef, useState } from 'react';
import {
  BarChart3,
  Camera,
  Check,
  EyeOff,
  Feather,
  MapPin,
  Maximize2,
  Send,
  Trash2,
  X,
} from 'lucide-react';
import { PlatformConfig, Post, StudentProfile } from '../../types';
import { api } from '../../api/client';
import { GlassButton } from '../glass';
import { UserAvatar } from '../common/UserAvatar';
import { MentionInput } from '../common/MentionInput';
import { triggerHaptic } from '../../utils/haptics';
import {
  clearPostDraft,
  COMPOSER_TAG_OPTIONS,
  formatDraftSavedTime,
  getPostDraftKey,
  loadPostDraft,
  POST_DRAFT_EVENT,
  PostDraft,
  savePostDraft,
} from '../../utils/postDrafts';

export type ComposeModalAction = 'photo' | 'poll' | 'location';

export interface ComposerPrefillRequest {
  id: number;
  text: string;
  tag?: string;
}

interface InlinePostComposerProps {
  profile: StudentProfile;
  platformConfig?: PlatformConfig | null;
  isAuthenticated?: boolean;
  onAddPost?: (
    post: Omit<Post, 'id' | 'timestamp' | 'likes' | 'commentsCount' | 'reposts' | 'comments'>
  ) => Promise<boolean> | boolean | void;
  onOpenComposeModal: (action?: ComposeModalAction) => void;
  onProfileUpdated?: (profile: StudentProfile) => void;
  onRequireAuth?: () => void;
  prefillRequest?: ComposerPrefillRequest | null;
}

export const InlinePostComposer: React.FC<InlinePostComposerProps> = ({
  profile,
  platformConfig,
  isAuthenticated = false,
  onAddPost,
  onOpenComposeModal,
  onProfileUpdated,
  onRequireAuth,
  prefillRequest,
}) => {
  const scope = 'feed';
  const draftKey = getPostDraftKey(profile.userId, scope);
  const postsFeature = platformConfig?.features?.find((f) => f.key === 'posts');
  const maxPostChars = Math.min(2000, Math.max(100, Number(postsFeature?.limits?.maxPostLength || 400)));
  const anonAllowed = platformConfig?.features?.find((f) => f.key === 'anonymous_posting')?.enabled !== false;
  const landmarksAllowed = platformConfig?.features?.find((f) => f.key === 'campus_landmarks')?.enabled !== false;
  const needsTermsAcceptance = Boolean(profile.userId && !profile.acceptedTermsVersion);

  const [isExpanded, setIsExpanded] = useState(false);
  const [content, setContent] = useState('');
  const [tag, setTag] = useState('General');
  const [isAnonymous, setIsAnonymous] = useState(false);
  const [draftSavedAt, setDraftSavedAt] = useState<number | null>(null);
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [isAcceptingTerms, setIsAcceptingTerms] = useState(false);
  const [submitError, setSubmitError] = useState<string | null>(null);
  const [, setTimeTick] = useState(0);

  const containerRef = useRef<HTMLDivElement>(null);
  const skipNextSaveRef = useRef(false);
  const lastHandledPrefillIdRef = useRef<number | null>(null);

  // Hydrate saved draft on mount or user switch
  useEffect(() => {
    const existing = loadPostDraft(profile.userId, scope);
    skipNextSaveRef.current = true;
    if (existing) {
      setContent(existing.content);
      setTag(existing.tag);
      setIsAnonymous(anonAllowed ? existing.isAnonymous : false);
      setDraftSavedAt(existing.updatedAt);
    } else {
      setContent('');
      setTag('General');
      setIsAnonymous(false);
      setDraftSavedAt(null);
    }
  }, [profile.userId, anonAllowed]);

  // Listen for draft updates made inside ComposeModal so both stay synced
  useEffect(() => {
    const handleDraftSync = (event: Event) => {
      const customEvent = event as CustomEvent<{ key: string; draft: PostDraft | null }>;
      if (!customEvent.detail || customEvent.detail.key !== draftKey) return;
      const incoming = customEvent.detail.draft;
      skipNextSaveRef.current = true;
      if (!incoming) {
        setContent('');
        setTag('General');
        setIsAnonymous(false);
        setDraftSavedAt(null);
        setIsExpanded(false);
      } else {
        setContent(incoming.content);
        setTag(incoming.tag);
        setIsAnonymous(anonAllowed ? incoming.isAnonymous : false);
        setDraftSavedAt(incoming.updatedAt);
      }
    };
    window.addEventListener(POST_DRAFT_EVENT, handleDraftSync as EventListener);
    return () => window.removeEventListener(POST_DRAFT_EVENT, handleDraftSync as EventListener);
  }, [draftKey, anonAllowed]);

  // Auto-save draft with light debounce
  useEffect(() => {
    if (skipNextSaveRef.current) {
      skipNextSaveRef.current = false;
      return;
    }
    const timer = window.setTimeout(() => {
      const saved = savePostDraft(profile.userId, scope, {
        content,
        tag,
        isAnonymous: anonAllowed ? isAnonymous : false,
      });
      setDraftSavedAt(saved ? saved.updatedAt : null);
    }, 220);
    return () => window.clearTimeout(timer);
  }, [content, tag, isAnonymous, profile.userId, anonAllowed]);

  // Keep relative "Draft saved Xm ago" fresh while expanded
  useEffect(() => {
    if (!draftSavedAt) return;
    const interval = window.setInterval(() => setTimeTick((t) => t + 1), 30000);
    return () => window.clearInterval(interval);
  }, [draftSavedAt]);

  // Handle prompt starter or external focus request from guided empty states
  useEffect(() => {
    if (!prefillRequest || prefillRequest.id === lastHandledPrefillIdRef.current) return;
    lastHandledPrefillIdRef.current = prefillRequest.id;
    setIsExpanded(true);
    setSubmitError(null);
    if (prefillRequest.text) {
      setContent(prefillRequest.text);
    }
    if (prefillRequest.tag && COMPOSER_TAG_OPTIONS.includes(prefillRequest.tag)) {
      setTag(prefillRequest.tag);
    }
    window.requestAnimationFrame(() => {
      containerRef.current?.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
      const textarea = containerRef.current?.querySelector('textarea');
      if (textarea) {
        textarea.focus();
        const len = textarea.value.length;
        textarea.setSelectionRange(len, len);
      }
    });
  }, [prefillRequest]);

  const flushDraftNow = () => {
    const saved = savePostDraft(profile.userId, scope, {
      content,
      tag,
      isAnonymous: anonAllowed ? isAnonymous : false,
    });
    setDraftSavedAt(saved ? saved.updatedAt : null);
  };

  const handleOpenExpandedModal = (action?: ComposeModalAction) => {
    triggerHaptic('tap');
    flushDraftNow();
    onOpenComposeModal(action);
  };

  const handleExpandInline = () => {
    triggerHaptic('tap');
    if (!isAuthenticated && !profile.userId) {
      onRequireAuth?.();
      return;
    }
    setIsExpanded(true);
    setSubmitError(null);
    window.requestAnimationFrame(() => {
      const textarea = containerRef.current?.querySelector('textarea');
      if (textarea) {
        textarea.focus();
        const len = textarea.value.length;
        textarea.setSelectionRange(len, len);
      }
    });
  };

  const handleDiscardDraft = () => {
    triggerHaptic('tap');
    skipNextSaveRef.current = true;
    clearPostDraft(profile.userId, scope);
    setContent('');
    setTag('General');
    setIsAnonymous(false);
    setDraftSavedAt(null);
    setSubmitError(null);
  };

  const handleSubmit = async (e?: React.FormEvent) => {
    if (e) e.preventDefault();
    if (isSubmitting || needsTermsAcceptance) return;
    const trimmed = content.trim();
    if (!trimmed) return;

    if (!onAddPost) {
      handleOpenExpandedModal();
      return;
    }

    setSubmitError(null);
    setIsSubmitting(true);

    const effectiveAnon = anonAllowed && isAnonymous;
    const basePostData = {
      content: trimmed,
      schoolTag: tag === 'General' ? undefined : tag,
      isAnonymous: effectiveAnon,
    };

    const payload = effectiveAnon
      ? {
          ...basePostData,
          authorName: 'Anonymous Member',
          authorHandle: '@anonymous',
          department: 'Anonymous',
          level: 'Hidden',
          avatarBg: 'bg-stone-700 text-stone-100',
          avatarInitials: 'AN',
          verified: false,
          operatorNote: 'Identity masked from peers. Traceable by authorized platform admins.',
        }
      : {
          ...basePostData,
          authorName: profile.name,
          authorHandle: profile.handle,
          department: profile.department,
          level: profile.level,
          avatarBg: profile.avatarBg || 'bg-[#171613] text-[#F5EFE3]',
          avatarInitials: profile.avatarInitials || 'SB',
          verified: profile.verified !== false,
        };

    try {
      const ok = await onAddPost(payload);
      if (ok === false) {
        setSubmitError('Unable to publish right now. Your draft has been kept safe.');
        return;
      }
      triggerHaptic('success');
      skipNextSaveRef.current = true;
      clearPostDraft(profile.userId, scope);
      setContent('');
      setTag('General');
      setIsAnonymous(false);
      setDraftSavedAt(null);
      setSubmitError(null);
      setIsExpanded(false);
    } catch (err: any) {
      setSubmitError(err?.message || 'Unable to publish right now. Your draft has been kept safe.');
    } finally {
      setIsSubmitting(false);
    }
  };

  const hasDraft = Boolean(content.trim() || tag !== 'General' || isAnonymous);
  const charsRemaining = maxPostChars - content.length;

  if (!isExpanded) {
    return (
      <div
        ref={containerRef}
        className="glass-cream rounded-2xl px-3.5 py-2.5 flex items-center gap-2.5 sm:gap-3 border border-[#171613]/10 dark:border-[#F5EFE3]/12 transition-colors hover:border-[#D98BA5]/60"
      >
        <UserAvatar
          name={profile.name}
          initials={profile.avatarInitials || 'SB'}
          bg={profile.avatarBg}
          avatarUrl={profile.avatarUrl}
          avatarThumbUrl={profile.avatarThumbUrl}
          size="md"
          className="w-9 h-9 shrink-0"
        />

        <button
          type="button"
          onClick={handleExpandInline}
          className="flex-1 min-w-0 text-left py-1.5 min-h-[40px] flex flex-col justify-center cursor-pointer group"
        >
          {hasDraft ? (
            <>
              <span className="text-xs md:text-sm font-medium text-[#171613] dark:text-[#F5EFE3] truncate">
                {content.trim() || 'Continue your post draft...'}
              </span>
              <span className="text-[11px] text-[#9E4B68] dark:text-[#E5A4BA] font-medium mt-0.5 truncate">
                {formatDraftSavedTime(draftSavedAt) || 'Draft saved'} · Tap to resume
              </span>
            </>
          ) : (
            <span className="text-xs md:text-sm text-[#635B52] dark:text-[#A89F95] group-hover:text-[#171613] dark:group-hover:text-[#F5EFE3] transition-colors truncate">
              What&apos;s happening on campus? Tap to write...
            </span>
          )}
        </button>

        <div className="flex items-center gap-1 shrink-0">
          <button
            type="button"
            onClick={() => handleOpenExpandedModal('photo')}
            aria-label="Add photos to a post"
            title="Add photos"
            className="w-9 h-9 rounded-xl glass-subtle border border-[#171613]/10 dark:border-[#F5EFE3]/12 hover:bg-[#F6E2E6]/70 dark:hover:bg-[#D98BA5]/20 text-[#635B52] dark:text-[#A89F95] hover:text-[#171613] dark:hover:text-[#F5EFE3] flex items-center justify-center transition-colors cursor-pointer"
          >
            <Camera className="w-4 h-4" />
          </button>
          <button
            type="button"
            onClick={() => handleOpenExpandedModal('poll')}
            aria-label="Create a poll"
            title="Create poll"
            className="hidden sm:flex w-9 h-9 rounded-xl glass-subtle border border-[#171613]/10 dark:border-[#F5EFE3]/12 hover:bg-[#F6E2E6]/70 dark:hover:bg-[#D98BA5]/20 text-[#635B52] dark:text-[#A89F95] hover:text-[#171613] dark:hover:text-[#F5EFE3] items-center justify-center transition-colors cursor-pointer"
          >
            <BarChart3 className="w-4 h-4" />
          </button>
          <button
            type="button"
            onClick={handleExpandInline}
            aria-label="Write a post"
            title="Write a post"
            className="glass-pink text-[#171613] w-9 h-9 rounded-xl flex items-center justify-center shrink-0 cursor-pointer hover:brightness-95 transition-all"
          >
            <Feather className="w-4 h-4" />
          </button>
        </div>
      </div>
    );
  }

  return (
    <div
      ref={containerRef}
      className="glass-cream rounded-2xl p-3.5 sm:p-4 border border-[#D98BA5]/55 dark:border-[#D98BA5]/40 shadow-sm animate-sb-in"
    >
      <form onSubmit={handleSubmit} className="flex flex-col gap-3">
        {/* Composer Identity & Controls Row */}
        <div className="flex items-center justify-between gap-2">
          <div className="flex items-center gap-2.5 min-w-0">
            <UserAvatar
              name={isAnonymous && anonAllowed ? 'Anonymous Member' : profile.name}
              initials={profile.avatarInitials || 'SB'}
              bg={profile.avatarBg}
              avatarUrl={profile.avatarUrl}
              avatarThumbUrl={profile.avatarThumbUrl}
              isAnonymous={isAnonymous && anonAllowed}
              size="md"
              className="w-9 h-9 shrink-0"
            />
            <div className="min-w-0">
              <div className="text-xs font-semibold text-[#171613] dark:text-[#F5EFE3] truncate">
                {isAnonymous && anonAllowed ? 'Anonymous Member' : profile.name}
              </div>
              <div className="text-[11px] text-[#635B52] dark:text-[#A89F95] truncate">
                {draftSavedAt
                  ? formatDraftSavedTime(draftSavedAt)
                  : isAnonymous && anonAllowed
                    ? 'Identity masked from peers'
                    : `${profile.handle} · ${profile.department}`}
              </div>
            </div>
          </div>

          <div className="flex items-center gap-1.5 shrink-0">
            {anonAllowed && (
              <button
                type="button"
                onClick={() => {
                  triggerHaptic('tap');
                  setIsAnonymous((prev) => !prev);
                }}
                aria-pressed={isAnonymous}
                className={`inline-flex items-center gap-1.5 px-2.5 py-1.5 min-h-[34px] rounded-xl text-[11px] font-medium border transition-colors cursor-pointer ${
                  isAnonymous
                    ? 'bg-[#171613] text-[#F5EFE3] border-[#171613] dark:bg-[#F5EFE3] dark:text-[#171613] dark:border-[#F5EFE3]'
                    : 'glass-subtle border-[#171613]/10 dark:border-[#F5EFE3]/12 text-[#635B52] dark:text-[#A89F95] hover:text-[#171613] dark:hover:text-[#F5EFE3]'
                }`}
              >
                {isAnonymous ? <Check className="w-3 h-3" /> : <EyeOff className="w-3 h-3" />}
                <span>{isAnonymous ? 'Anonymous' : 'Anon'}</span>
              </button>
            )}

            <button
              type="button"
              onClick={() => handleOpenExpandedModal()}
              aria-label="Open full post composer"
              title="Open full composer (photos, polls, locations)"
              className="w-8 h-8 rounded-xl glass-subtle border border-[#171613]/10 dark:border-[#F5EFE3]/12 text-[#635B52] dark:text-[#A89F95] hover:text-[#171613] dark:hover:text-[#F5EFE3] flex items-center justify-center cursor-pointer transition-colors"
            >
              <Maximize2 className="w-3.5 h-3.5" />
            </button>

            <button
              type="button"
              onClick={() => {
                triggerHaptic('tap');
                flushDraftNow();
                setIsExpanded(false);
              }}
              aria-label="Collapse composer"
              title={hasDraft ? 'Collapse (draft stays saved)' : 'Close'}
              className="w-8 h-8 rounded-xl glass-subtle border border-[#171613]/10 dark:border-[#F5EFE3]/12 text-[#635B52] dark:text-[#A89F95] hover:text-[#171613] dark:hover:text-[#F5EFE3] flex items-center justify-center cursor-pointer transition-colors"
            >
              <X className="w-3.5 h-3.5" />
            </button>
          </div>
        </div>

        {/* Text Input */}
        <div
          onKeyDown={(e) => {
            if ((e.metaKey || e.ctrlKey) && e.key === 'Enter') {
              e.preventDefault();
              void handleSubmit();
            }
          }}
        >
          <MentionInput
            as="textarea"
            value={content}
            onChange={(nextVal) => {
              setContent(nextVal);
              if (submitError) setSubmitError(null);
            }}
            placement="below"
            placeholder="Share a campus update, question, hostel report, or tag @handle..."
            rows={3}
            maxLength={maxPostChars}
            className="w-full rounded-xl p-3 text-sm text-[#171613] dark:text-[#F5EFE3] placeholder:text-[#635B52] dark:placeholder:text-[#A89F95] glass-input resize-none leading-relaxed"
          />
        </div>

        {/* Channel Tag Selector */}
        <div className="flex items-center gap-1.5 overflow-x-auto pb-0.5 scrollbar-none">
          {COMPOSER_TAG_OPTIONS.map((option) => {
            const active = tag === option;
            return (
              <button
                key={option}
                type="button"
                onClick={() => {
                  triggerHaptic('tap');
                  setTag(option);
                }}
                className={`px-2.5 py-1.5 min-h-[32px] rounded-lg text-[11px] font-semibold whitespace-nowrap shrink-0 transition-colors cursor-pointer border ${
                  active
                    ? 'bg-[#171613] text-[#F5EFE3] border-[#171613] dark:bg-[#D98BA5] dark:text-[#171613] dark:border-[#D98BA5]'
                    : 'glass-subtle border-[#171613]/10 dark:border-[#F5EFE3]/10 text-[#635B52] dark:text-[#A89F95] hover:text-[#171613] dark:hover:text-[#F5EFE3]'
                }`}
              >
                {option}
              </button>
            );
          })}
        </div>

        {needsTermsAcceptance && (
          <div className="p-3 rounded-xl bg-[#F6E2E6]/85 dark:bg-[#4A2532]/70 border border-[#9E4B68]/60 text-xs flex flex-col sm:flex-row sm:items-center justify-between gap-2.5">
            <div className="text-[#171613] dark:text-[#F5EFE3] leading-relaxed">
              Accept our{' '}
              <a href="/terms" target="_blank" rel="noopener noreferrer" className="font-semibold underline">
                Terms &amp; Community Guidelines
              </a>{' '}
              before publishing posts.
            </div>
            <GlassButton
              type="button"
              variant="pink"
              size="sm"
              loading={isAcceptingTerms}
              onClick={async () => {
                setIsAcceptingTerms(true);
                setSubmitError(null);
                try {
                  const res = await api.acceptTerms();
                  onProfileUpdated?.({ ...profile, acceptedTermsVersion: res.acceptedTermsVersion });
                  triggerHaptic('success');
                } catch (err: any) {
                  setSubmitError(err?.message || 'Unable to record Terms acceptance right now.');
                } finally {
                  setIsAcceptingTerms(false);
                }
              }}
            >
              Accept &amp; Enable
            </GlassButton>
          </div>
        )}

        {submitError && (
          <div className="p-2.5 rounded-xl bg-[#F6E2E6] dark:bg-[#D98BA5]/20 border border-[#9E4B68] text-[#171613] dark:text-[#F5EFE3] text-xs font-medium">
            {submitError}
          </div>
        )}

        {/* Footer Toolbar */}
        <div className="flex items-center justify-between gap-2 pt-2 border-t border-[#171613]/10 dark:border-[#F5EFE3]/10 flex-wrap">
          <div className="flex items-center gap-1">
            <button
              type="button"
              onClick={() => handleOpenExpandedModal('photo')}
              className="inline-flex items-center gap-1.5 px-2.5 py-1.5 min-h-[36px] rounded-xl glass-subtle border border-[#171613]/10 dark:border-[#F5EFE3]/10 text-[11px] font-medium text-[#635B52] dark:text-[#A89F95] hover:text-[#171613] dark:hover:text-[#F5EFE3] hover:bg-[#F6E2E6]/60 dark:hover:bg-[#D98BA5]/15 cursor-pointer transition-colors"
            >
              <Camera className="w-3.5 h-3.5 text-[#9E4B68] dark:text-[#E5A4BA]" />
              <span>Photo</span>
            </button>
            <button
              type="button"
              onClick={() => handleOpenExpandedModal('poll')}
              className="inline-flex items-center gap-1.5 px-2.5 py-1.5 min-h-[36px] rounded-xl glass-subtle border border-[#171613]/10 dark:border-[#F5EFE3]/10 text-[11px] font-medium text-[#635B52] dark:text-[#A89F95] hover:text-[#171613] dark:hover:text-[#F5EFE3] hover:bg-[#F6E2E6]/60 dark:hover:bg-[#D98BA5]/15 cursor-pointer transition-colors"
            >
              <BarChart3 className="w-3.5 h-3.5 text-[#9E4B68] dark:text-[#E5A4BA]" />
              <span>Poll</span>
            </button>
            {landmarksAllowed && (
              <button
                type="button"
                onClick={() => handleOpenExpandedModal('location')}
                className="inline-flex items-center gap-1.5 px-2.5 py-1.5 min-h-[36px] rounded-xl glass-subtle border border-[#171613]/10 dark:border-[#F5EFE3]/10 text-[11px] font-medium text-[#635B52] dark:text-[#A89F95] hover:text-[#171613] dark:hover:text-[#F5EFE3] hover:bg-[#F6E2E6]/60 dark:hover:bg-[#D98BA5]/15 cursor-pointer transition-colors"
              >
                <MapPin className="w-3.5 h-3.5 text-[#9E4B68] dark:text-[#E5A4BA]" />
                <span className="hidden sm:inline">Location</span>
              </button>
            )}
          </div>

          <div className="flex items-center gap-2 ml-auto">
            {hasDraft && (
              <button
                type="button"
                onClick={handleDiscardDraft}
                disabled={isSubmitting}
                className="inline-flex items-center gap-1 px-2 py-1.5 min-h-[36px] rounded-lg text-[11px] font-medium text-[#635B52] dark:text-[#A89F95] hover:text-[#9E4B68] dark:hover:text-[#E5A4BA] cursor-pointer transition-colors"
              >
                <Trash2 className="w-3.5 h-3.5" />
                <span>Discard</span>
              </button>
            )}
            <span
              className={`text-[11px] font-mono tabular-nums ${
                charsRemaining < 100
                  ? 'text-[#9E4B68] dark:text-[#E5A4BA] font-semibold'
                  : 'text-[#635B52] dark:text-[#A89F95]'
              }`}
            >
              {content.length}/{maxPostChars}
            </span>
            <GlassButton
              type="submit"
              variant="pink"
              size="sm"
              loading={isSubmitting}
              disabled={isSubmitting || needsTermsAcceptance || !content.trim()}
            >
              <Send className="w-3.5 h-3.5" />
              <span>{isSubmitting ? 'Posting...' : 'Post'}</span>
            </GlassButton>
          </div>
        </div>
      </form>
    </div>
  );
};
