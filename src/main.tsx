/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import ReactDOM from 'react-dom/client';
import App from './App.js';
import './styles.css';

// Note: intentionally NOT wrapped in <React.StrictMode>. StrictMode
// double-invokes effects in development, which would call into the
// IFC-Lite WASM geometry module from two GeometryProcessor instances
// nearly simultaneously. The WASM module holds an internal mutex around
// its parsing state and isn't built for concurrent access, so the second
// call crashes with "cannot recursively acquire mutex" / "memory access
// out of bounds". Skipping StrictMode avoids that double-invocation.
ReactDOM.createRoot(document.getElementById('root')!).render(<App />);
