// Shared dialog policy for the browser harnesses. Playwright's dialog.dismiss()
// on a beforeunload prompt means "stay on the page": the navigation never
// starts and page.reload() waits until it times out. A user choosing "Leave"
// is dialog.accept(), which is what a test-setup reload needs.
export async function handleDialog(dialog, errors) {
  if (dialog.type() === "beforeunload") {
    await dialog.accept();
    return;
  }
  errors.push(new Error(`Unexpected dialog: ${dialog.message()}`));
  await dialog.dismiss();
}
