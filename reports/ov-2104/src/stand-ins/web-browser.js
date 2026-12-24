export async function openAuthSessionAsync(url, redirect) {
  const back = await window.walkSheet(url, redirect)
  return back ? { type: 'success', url: back } : { type: 'cancel' }
}
