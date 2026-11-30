import { useState, type ComponentProps } from 'react'
import { LuEye, LuEyeOff, LuLockKeyhole } from 'react-icons/lu'
import { Input } from '../../../components/ui/input'

export function PasswordInput(props: Omit<ComponentProps<'input'>, 'type'>) {
  const [visible, setVisible] = useState(false)

  return (
    <div className="input-wrap">
      <LuLockKeyhole className="input-icon" aria-hidden="true" />
      <Input {...props} className="input-with-action" type={visible ? 'text' : 'password'} />
      <button
        type="button"
        className="password-toggle"
        aria-controls={props.id}
        aria-label={visible ? 'Hide password' : 'Show password'}
        onClick={() => setVisible((value) => !value)}
      >
        {visible ? <LuEyeOff aria-hidden="true" /> : <LuEye aria-hidden="true" />}
      </button>
    </div>
  )
}
