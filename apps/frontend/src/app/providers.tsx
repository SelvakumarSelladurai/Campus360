import { StrictMode, type PropsWithChildren } from 'react'

export default function Providers({ children }: PropsWithChildren) {
  return <StrictMode>{children}</StrictMode>
}
