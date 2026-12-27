export default async function waitForApp() {
  const url = `${process.env.BASE_URL}/api/health`
  for (const deadline = Date.now() + 30_000; Date.now() < deadline; await new Promise((r) => setTimeout(r, 250))) {
    if ((await fetch(url).catch(() => undefined))?.ok) return
  }
  throw new Error(`NoctuaPlan did not answer at ${url}`)
}
