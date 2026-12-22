import { Card } from '@/components/ui/card'

export function App() {
  return (
    <main className="grid min-h-dvh place-items-center p-5">
      <Card className="w-full max-w-md gap-3 p-8">
        <p className="text-xs font-bold tracking-widest text-primary uppercase">Match centre</p>
        <h1 className="text-4xl font-bold tracking-tight">Krikbuzz Live</h1>
        <p>Development preview. Match features are coming soon.</p>
      </Card>
    </main>
  )
}
