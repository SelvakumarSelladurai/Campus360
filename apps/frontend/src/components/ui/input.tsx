import type { ComponentProps } from 'react'

export function Input({ className, ...props }: ComponentProps<'input'>) {
  return <input {...props} className={['input min-h-[50px] w-full text-base', className].filter(Boolean).join(' ')} />
}
