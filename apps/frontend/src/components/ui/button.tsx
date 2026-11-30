import type { ComponentProps } from 'react'

export function Button({ className, type = 'button', ...props }: ComponentProps<'button'>) {
  return <button {...props} type={type} className={['btn btn-primary min-h-[50px] text-[.9375rem]', className].filter(Boolean).join(' ')} />
}
