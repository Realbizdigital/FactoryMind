'use client';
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

/** Confirmation for deleting one browser report (`pending` is its ID) or all of them (`'all'`). */
export function ReportsDeleteDialog({
  pending,
  onCancel,
  onConfirm,
}: {
  pending: string | null;
  onCancel: () => void;
  onConfirm: (target: string) => void;
}) {
  return (
    <AlertDialog
      open={pending !== null}
      onOpenChange={(open) => {
        if (!open) onCancel();
      }}
    >
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle>
            {pending === 'all'
              ? 'Clear all saved reports?'
              : 'Delete this report?'}
          </AlertDialogTitle>
          <AlertDialogDescription>
            This removes browser-stored summaries permanently. Export reports
            first if you need a copy.
          </AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogCancel>Cancel</AlertDialogCancel>
          <AlertDialogAction
            onClick={() => {
              if (pending !== null) onConfirm(pending);
            }}
          >
            Confirm deletion
          </AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}
