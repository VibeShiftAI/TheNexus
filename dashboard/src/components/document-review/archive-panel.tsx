"use client";

/**
 * Archived document records on the review page (task 472b1785, contract §16).
 *
 * ArchiveBanner: on an archived record, that it is archived, which record stands in its place (a link), when and on
 * whose instruction, that nothing was deleted, and a Restore button that brings it back to the lists as it was.
 * ArchivedRecordsNotice: on the record that stands, the records archived in its favour, each a link.
 *
 * Restore needs Robert's own operator proof (the request helper in lib/document-review.ts uses his local operator
 * session); nothing here archives anything. Archiving is the Praxis tool route, on his cited instruction.
 */
import Link from "next/link";
import { useState } from "react";
import { ArchiveRestore, Archive } from "lucide-react";
import { documentHref, restoreDocument, DocumentApiError, type DocumentArchive, type DocumentArchiveRef } from "@/lib/document-review";

function formatWhen(iso: string | null | undefined): string {
    if (!iso) return "an unknown time";
    const date = new Date(iso);
    return Number.isNaN(date.getTime()) ? iso : date.toLocaleString();
}

function RecordLink({ doc, attr }: { doc: DocumentArchiveRef; attr: string }) {
    if (!doc.exists) return <span className="font-mono" {...{ [attr]: doc.document_id }}>{doc.document_id} (no longer registered)</span>;
    return (
        <Link href={documentHref(doc.document_id)} className="underline decoration-slate-500 underline-offset-2 hover:text-white" {...{ [attr]: doc.document_id }}>
            {doc.title || doc.document_id}
        </Link>
    );
}

/** The archive in force on this record, with the record that stands and the way back. */
export function ArchiveBanner({ archive, documentId, onRestored }: { archive: DocumentArchive; documentId: string; onRestored: () => void | Promise<void> }) {
    const [restoring, setRestoring] = useState(false);
    const [error, setError] = useState<string | null>(null);
    async function restore() {
        setRestoring(true);
        setError(null);
        try {
            await restoreDocument(documentId);
            await onRestored();
        } catch (err) {
            setError(err instanceof DocumentApiError || err instanceof Error ? err.message : "The record could not be restored");
        } finally {
            setRestoring(false);
        }
    }
    const quote = typeof archive.instruction?.quote === "string" ? archive.instruction.quote : null;
    return (
        <div role="status" className="mb-4 flex flex-wrap items-start gap-2 rounded-lg border border-slate-500 bg-slate-900/80 p-3 text-xs text-slate-200" data-archive-banner="">
            <Archive size={14} className="mt-0.5 shrink-0 text-slate-400" aria-hidden="true" />
            <div className="min-w-0 flex-1 space-y-1">
                <p>
                    <span className="mr-2 inline-flex items-center rounded-full border border-slate-400 px-1.5 py-px text-[11px] text-slate-200">Archived</span>
                    <strong className="font-semibold">This record is archived ({formatWhen(archive.archived_at)})</strong>
                </p>
                <p data-archive-standing="">
                    <RecordLink doc={archive.standing} attr="data-archive-standing-link" /> stands in its place{archive.standing.archived ? " (and is itself archived now)" : ""}.
                </p>
                <p className="text-slate-400" data-archive-instruction="">
                    Archived on your instruction{quote ? <> (“{quote}”)</> : null}{archive.reason ? <>: {archive.reason}</> : null}.
                </p>
                <p className="text-slate-400">
                    Nothing was deleted: its revisions, reviews, comments and history are kept. It is out of the document lists and Reviews and takes no review, decision or new version until it is restored. Restore brings it back as it was.
                </p>
                {error && <p role="alert" className="text-rose-300" data-archive-restore-error="">{error}</p>}
            </div>
            <button
                type="button"
                onClick={() => void restore()}
                disabled={restoring}
                className="inline-flex shrink-0 items-center gap-1 rounded-md border border-slate-500 px-2 py-1 text-slate-100 hover:bg-slate-800 disabled:opacity-60 max-lg:min-h-11"
                data-archive-restore=""
            >
                <ArchiveRestore size={13} aria-hidden="true" /> {restoring ? "Restoring…" : "Restore"}
            </button>
        </div>
    );
}

/** On the record that stands: the records archived in its favour. */
export function ArchivedRecordsNotice({ records }: { records: (DocumentArchiveRef & { archive_id: string; archived_at: string })[] }) {
    if (!records.length) return null;
    return (
        <div role="status" className="mb-4 flex items-start gap-2 rounded-lg border border-slate-700 bg-slate-900/60 p-3 text-xs text-slate-300" data-archived-records="">
            <Archive size={14} className="mt-0.5 shrink-0 text-slate-500" aria-hidden="true" />
            <p className="min-w-0 flex-1">
                This record stands in the place of {records.length === 1 ? "an archived record" : `${records.length} archived records`}:{" "}
                {records.map((record, i) => (
                    <span key={record.archive_id}>{i ? ", " : ""}<RecordLink doc={record} attr="data-archived-record-link" /> (archived {formatWhen(record.archived_at)})</span>
                ))}.
            </p>
        </div>
    );
}
