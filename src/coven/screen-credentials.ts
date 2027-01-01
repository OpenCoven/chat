import { useCallback, useState } from 'react';

// Only user-entered values belong to a form. The saved secret travels directly
// from the native password store to the bound ARD challenge, never to React.
export function useScreenCredentials(saved: boolean) {
  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const [remember, setRemember] = useState(false);
  const [manual, setManual] = useState(false);
  const chooseManual = useCallback((value: boolean) => {
    setManual(value);
    setRemember(false);
    setUsername('');
    setPassword('');
  }, []);
  return {
    username,
    password,
    remember,
    setRemember,
    chooseManual,
    useSaved: saved && !manual,
    setUsername(value: string) {
      setManual(true);
      setUsername(value);
    },
    setPassword(value: string) {
      setManual(true);
      setPassword(value);
    },
  };
}
