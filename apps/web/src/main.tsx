/** @format */

import './index.css';

import App from './App';
import { DialogProvider } from './components/suite/DialogProvider';
import React from 'react';
import ReactDOM from 'react-dom/client';
import { XernerxProvider } from '@xernerx/react-providers';

ReactDOM.createRoot(document.getElementById('root')!).render(
	<React.StrictMode>
		<XernerxProvider
			theme={{ defaultTheme: 'system', persist: false }}
			toast={{ location: 'right bottom' }}
			dirtyState={{ location: 'middle bottom' }}
			sidebar={{ defaultState: 'open', persistState: true, stateStorageKey: 'xernerx_panel_sidebar_state', storagePrefix: 'xernerx-panel' }}
			shortcuts={{}}
			refresh={{}}
			cookies={false}
			contextMenu
			loading
		>
			<DialogProvider>
				<App />
			</DialogProvider>
		</XernerxProvider>
	</React.StrictMode>
);
