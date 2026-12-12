type PlaceholderPageProps = {
  title: string
  description: string
}

export function PlaceholderPage({ title, description }: PlaceholderPageProps) {
  return (
    <section className="fallback-surface rounded-2xl border p-8 shadow-sm sm:p-12">
      <h1 className="text-3xl font-semibold tracking-tight sm:text-4xl">
        {title}
      </h1>
      <p className="mt-4 text-base leading-relaxed text-(--muted)">{description}</p>
    </section>
  )
}
