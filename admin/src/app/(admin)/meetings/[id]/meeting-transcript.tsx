'use client';

import { LockKeyhole, MessageSquareText, ShieldAlert } from 'lucide-react';
import { useId, useMemo, useState, type FormEvent } from 'react';

import { useAdminSession } from '@/components/auth/admin-session';
import { EmptyState } from '@/components/common/states';
import { SearchInput } from '@/components/data-table/search-input';
import { Button } from '@/components/ui/button';
import { Label } from '@/components/ui/label';
import { Spinner } from '@/components/ui/spinner';
import { Textarea } from '@/components/ui/textarea';
import { getErrorMessage } from '@/lib/api/errors';
import { useOpenTranscript } from '@/lib/api/meetings';
import type { TranscriptSegment } from '@/lib/api/types';
import { formatTimestamp } from '@/lib/utils';

const REASON_MIN = 10;
const REASON_MAX = 500;

/** Fixed speaker colours, assigned in order of first appearance (never cycled by rank). */
const SPEAKER_COLORS = [
  'text-sky-700 dark:text-sky-300',
  'text-orange-700 dark:text-orange-300',
  'text-emerald-700 dark:text-emerald-300',
  'text-violet-700 dark:text-violet-300',
  'text-pink-700 dark:text-pink-300',
  'text-amber-700 dark:text-amber-300',
];

/**
 * A transcript is the user's private conversation. Only admin and above can open it, they must give a
 * reason, and the API writes every view (with the reason) to the audit log before returning it. Nothing is
 * cached: leaving the tab or reloading the page asks for a reason again.
 */
export function TranscriptPanel({ meetingId }: { meetingId: string }) {
  const { can } = useAdminSession();
  const open = useOpenTranscript(meetingId);

  if (!can('admin')) {
    return (
      <EmptyState
        icon={<LockKeyhole />}
        title="Transcript restricted"
        description="Transcripts are users' private conversations. Only Admin and Super admin roles can open them, and every view is recorded in the audit log."
      />
    );
  }
  if (!open.data) {
    return (
      <ReasonForm
        pending={open.isPending}
        error={open.isError ? getErrorMessage(open.error) : null}
        onSubmit={(reason) => open.mutate(reason)}
      />
    );
  }
  return <TranscriptView segments={open.data} />;
}

function ReasonForm({
  pending,
  error,
  onSubmit,
}: {
  pending: boolean;
  error: string | null;
  onSubmit: (reason: string) => void;
}) {
  const id = useId();
  const [reason, setReason] = useState('');
  const trimmed = reason.trim();
  const valid = trimmed.length >= REASON_MIN && trimmed.length <= REASON_MAX;

  function submit(e: FormEvent) {
    e.preventDefault();
    if (valid && !pending) onSubmit(trimmed);
  }

  return (
    <form onSubmit={submit} className="max-w-2xl space-y-4 rounded-xl border bg-card p-5">
      <div className="flex gap-3">
        <ShieldAlert className="mt-0.5 size-5 shrink-0 text-amber-600 dark:text-amber-400" aria-hidden />
        <div className="space-y-1">
          <p className="font-medium">This is a user&apos;s private conversation</p>
          <p className="text-sm text-muted-foreground">
            Say why you need to read it. Your name, the reason and the time are saved in the audit log.
          </p>
        </div>
      </div>
      <div className="space-y-2">
        <Label htmlFor={id}>Reason</Label>
        <Textarea
          id={id}
          value={reason}
          onChange={(e) => setReason(e.target.value)}
          maxLength={REASON_MAX}
          rows={3}
          placeholder="e.g. Support ticket #4821: user reports missing action items"
          aria-invalid={error ? true : undefined}
        />
        <p className="text-xs text-muted-foreground">
          At least {REASON_MIN} characters ({trimmed.length}/{REASON_MAX})
        </p>
        {error ? (
          <p className="text-sm text-destructive" role="alert">
            {error}
          </p>
        ) : null}
      </div>
      <Button type="submit" disabled={!valid || pending}>
        {pending ? <Spinner /> : null}
        Open transcript
      </Button>
    </form>
  );
}

function TranscriptView({ segments: all }: { segments: TranscriptSegment[] }) {
  const [filter, setFilter] = useState('');

  const speakerColor = useMemo(() => {
    const map = new Map<string, string>();
    for (const seg of all) {
      if (!map.has(seg.speaker)) map.set(seg.speaker, SPEAKER_COLORS[map.size % SPEAKER_COLORS.length] ?? '');
    }
    return map;
  }, [all]);

  const segments = useMemo(() => {
    const needle = filter.trim().toLowerCase();
    if (!needle) return all;
    return all.filter((s) => s.text.toLowerCase().includes(needle) || s.speaker.toLowerCase().includes(needle));
  }, [all, filter]);

  if (all.length === 0) {
    return (
      <EmptyState
        icon={<MessageSquareText />}
        title="No transcript"
        description="Captions appear here while the bot is in the call, or after an upload is transcribed."
      />
    );
  }

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <SearchInput value={filter} onChange={setFilter} placeholder="Filter transcript" delay={150} />
        <p className="text-sm text-muted-foreground">
          {segments.length} of {all.length} segments · {speakerColor.size} speaker{speakerColor.size === 1 ? '' : 's'}
        </p>
      </div>
      {segments.length === 0 ? (
        <EmptyState title="No segments match" description="Try a different word or speaker name." />
      ) : (
        <ol className="divide-y rounded-xl border bg-card">
          {segments.map((seg) => (
            <li key={seg.seq} className="flex gap-3 px-4 py-3">
              <span className="mt-0.5 w-12 shrink-0 font-mono text-xs text-muted-foreground tabular-nums">
                {formatTimestamp(seg.startMs)}
              </span>
              <div className="min-w-0 space-y-0.5">
                <p className={`text-xs font-semibold ${speakerColor.get(seg.speaker) ?? ''}`}>{seg.speaker}</p>
                <p className="text-sm leading-relaxed whitespace-pre-wrap">{seg.text}</p>
              </div>
            </li>
          ))}
        </ol>
      )}
    </div>
  );
}
