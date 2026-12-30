/** @format */

import React, { createContext, useCallback, useContext, useRef, useState } from 'react';
import { Button, Input } from '@xernerx/react-ui';
import { Confirm, Modal } from '@xernerx/react-components';

export interface ConfirmDialogOptions {
	title: string;
	message: string;
	confirmLabel?: string;
	cancelLabel?: string;
	variant?: 'danger' | 'primary';
}

export interface PromptDialogOptions {
	title: string;
	message?: string;
	placeholder?: string;
	defaultValue?: string;
	confirmLabel?: string;
	cancelLabel?: string;
}

interface DialogContextValue {
	confirm: (options: ConfirmDialogOptions) => Promise<boolean>;
	prompt: (options: PromptDialogOptions) => Promise<string | null>;
}

const DialogContext = createContext<DialogContextValue | null>(null);

type ActiveDialog =
	| {
			kind: 'confirm';
			options: ConfirmDialogOptions;
			resolve: (value: boolean) => void;
	  }
	| {
			kind: 'prompt';
			options: PromptDialogOptions;
			resolve: (value: string | null) => void;
	  };

export function DialogProvider({ children }: { children: React.ReactNode }) {
	const [active, setActive] = useState<ActiveDialog | null>(null);
	const [draft, setDraft] = useState('');
	const activeRef = useRef<ActiveDialog | null>(null);
	activeRef.current = active;

	const closeWithCancel = useCallback(() => {
		const cur = activeRef.current;
		if (!cur) return;
		setActive(null);
		if (cur.kind === 'confirm') cur.resolve(false);
		else cur.resolve(null);
	}, []);

	const confirm = useCallback((options: ConfirmDialogOptions): Promise<boolean> => {
		return new Promise<boolean>((resolve) => {
			if (activeRef.current) {
				if (activeRef.current.kind === 'confirm') activeRef.current.resolve(false);
				else activeRef.current.resolve(null);
			}
			setActive({ kind: 'confirm', options, resolve });
		});
	}, []);

	const prompt = useCallback((options: PromptDialogOptions): Promise<string | null> => {
		return new Promise<string | null>((resolve) => {
			if (activeRef.current) {
				if (activeRef.current.kind === 'confirm') activeRef.current.resolve(false);
				else activeRef.current.resolve(null);
			}
			setDraft(options.defaultValue ?? '');
			setActive({ kind: 'prompt', options, resolve });
		});
	}, []);

	const handleConfirmAccept = useCallback(() => {
		const cur = activeRef.current;
		if (!cur || cur.kind !== 'confirm') return;
		setActive(null);
		cur.resolve(true);
	}, []);

	const handlePromptSubmit = (e: React.FormEvent) => {
		e.preventDefault();
		const cur = activeRef.current;
		if (!cur || cur.kind !== 'prompt') return;
		setActive(null);
		const trimmed = draft.trim();
		cur.resolve(trimmed ? trimmed : null);
	};

	return (
		<DialogContext.Provider value={{ confirm, prompt }}>
			{children}

			{active?.kind === 'confirm' && (
				<Confirm
					open
					onOpenChange={(open) => {
						if (!open) closeWithCancel();
					}}
					onCancel={closeWithCancel}
					onConfirm={handleConfirmAccept}
					title={active.options.title}
					description={active.options.message}
					confirmLabel={active.options.confirmLabel || 'Confirm'}
					cancelLabel={active.options.cancelLabel || 'Cancel'}
					variant={active.options.variant ?? 'danger'}
				/>
			)}

			{active?.kind === 'prompt' && (
				<Modal
					open
					size="md"
					onOpenChange={(open) => {
						if (!open) closeWithCancel();
					}}
					title={active.options.title}
					description={active.options.message}
				>
					<form onSubmit={handlePromptSubmit} className="space-y-4">
						<Input
							autoFocus
							required
							value={draft}
							onChange={(e) => setDraft(e.target.value)}
							placeholder={active.options.placeholder}
							className="font-mono"
						/>
						<div className="flex justify-end gap-2 pt-1">
							<Button type="button" size="sm" ghost onClick={closeWithCancel}>
								{active.options.cancelLabel || 'Cancel'}
							</Button>
							<Button type="submit" size="sm" variant="primary">
								{active.options.confirmLabel || 'Create'}
							</Button>
						</div>
					</form>
				</Modal>
			)}
		</DialogContext.Provider>
	);
}

export function useDialog(): DialogContextValue {
	const ctx = useContext(DialogContext);
	if (!ctx) {
		throw new Error('useDialog must be used within a DialogProvider');
	}
	return ctx;
}
