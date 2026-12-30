import PublishPage from "./matrix-publish-page"

export default async function Page({ searchParams }: {
  searchParams: Promise<{ draft?: string, package?: string, material?: string }>
}) {
  const { draft, package: packageId, material } = await searchParams
  return <PublishPage key={`${draft}-${packageId}-${material}`} draftId={draft} packageId={packageId} materialId={material} />
}
