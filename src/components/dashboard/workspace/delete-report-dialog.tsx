'use client';
import type { ServerReport } from '@/server/reports';
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from '@/components/ui/alert-dialog';

/** Confirms deleting a server report; closing it in any way keeps the report. */
export function DeleteReportDialog({
  report,
  onClose,
  onConfirm,
}: {
  report: ServerReport | null;
  onClose: () => void;
  onConfirm: (report: ServerReport) => void;
}) {
  return (
    <AlertDialog
      open={!!report}
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
    >
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle>Delete this server report?</AlertDialogTitle>
          <AlertDialogDescription>
            This permanently removes the account report. Export it first if you
            need a copy. A deletion audit event is retained.
          </AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogCancel>Keep report</AlertDialogCancel>
          <AlertDialogAction
            onClick={() => {
              onClose();
              if (report) onConfirm(report);
            }}
          >
            Confirm permanent deletion
          </AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}
