import React, { useEffect, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { invoke } from '@forge/bridge';
function App() {
  const [data, setData] = useState('Loading…');
  useEffect(() => { invoke('getText').then(setData).catch((e) => setData('Error: ' + e.message)); }, []);
  return <pre style={{ whiteSpace: 'pre-wrap', font: '12px monospace' }}>{data}</pre>;
}
createRoot(document.getElementById('root')).render(<App />);
