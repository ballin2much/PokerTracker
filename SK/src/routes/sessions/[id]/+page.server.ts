import { error, fail } from '@sveltejs/kit';
import type { PageServerLoad, Actions } from './$types';
import {
	Collections,
	type SessionPerformanceResponse,
	type SessionResponse,
	type UsersResponse
} from '$lib';

export const load: PageServerLoad = async ({ locals, params }) => {
	try {
		const session = await locals.pb
			.collection(Collections.Session)
			.getOne<SessionResponse>(params.id);

		// Fetch performance records and expand the user
		const performances = await locals.pb
			.collection(Collections.SessionPerformance)
			.getFullList<SessionPerformanceResponse<{ user: UsersResponse }>>({
				filter: `session = "${params.id}"`,
				expand: 'user'
			});

		// Calculate net winnings and sort by Net Chips descending
		const leaderboard = performances
			.map((p) => {
				const buy_in_count = p.buy_in_count || 0;
				const ending_stack = p.ending_stack || 0;
				const total_buy_in_chips = buy_in_count * (session.chip_buy_in_amount || 0);

				const net_chips = ending_stack - total_buy_in_chips;
				const net_dollars = net_chips * (session.dollar_multiplier || 0);

				return {
					...p,
					net_chips,
					net_dollars
				};
			})
			.sort((a, b) => b.net_chips - a.net_chips);

		// Fetch chip denominations for the calculator
		const chips = await locals.pb.collection(Collections.ChipCollection).getFullList({
			sort: 'denomination'
		});

		const users = locals.user?.admin
			? await locals.pb.collection(Collections.Users).getFullList<UsersResponse>({ sort: 'username' })
			: [];
		const playerIds = new Set(performances.map((p) => p.user));
		return { session, leaderboard, chips, availablePlayers: users.filter((u) => !playerIds.has(u.id)) };
	} catch (err) {
		console.error('Fetch Session Detail Error:', err);
		// Throw the actual error status if available, otherwise default to 500
		const status = err && typeof err === 'object' && 'status' in err ? Number(err.status) : 500;
		const message = err instanceof Error ? err.message : 'Session not found';
		error(status || 500, message);
	}
};

export const actions: Actions = {
	addSessionPlayer: async ({ locals, params, request }) => {
		if (!locals.user?.admin) return fail(403, { message: 'Only admins can add players to a session.' });
		const userId = (await request.formData()).get('userId');
		if (typeof userId !== 'string' || !userId) return fail(400, { message: 'Select a player to add.' });
		try {
			await locals.pb.collection(Collections.Session).getOne(params.id);
			await locals.pb.collection(Collections.Users).getOne(userId);
			const existing = await locals.pb.collection(Collections.SessionPerformance).getList(1, 1, {
				filter: locals.pb.filter('session = {:session} && user = {:user}', { session: params.id, user: userId })
			});
			if (existing.items.length) return fail(400, { message: 'That player is already in this session.' });
			await locals.pb.collection(Collections.SessionPerformance).create({
				session: params.id, user: userId, buy_in_count: 1, ending_stack: 0
			});
			return { success: true };
		} catch (err) {
			console.error('Add Session Player Error:', err);
			return fail(400, { message: 'Failed to add player to session.' });
		}
	},
	removeSessionPlayer: async ({ locals, params, request }) => {
		if (!locals.user?.admin) return fail(403, { message: 'Only admins can remove players from a session.' });
		const performanceId = (await request.formData()).get('performanceId');
		if (typeof performanceId !== 'string' || !performanceId) return fail(400, { message: 'Select a player to remove.' });
		try {
			const performance = await locals.pb.collection(Collections.SessionPerformance).getOne<SessionPerformanceResponse>(performanceId);
			if (performance.session !== params.id) return fail(400, { message: 'Player does not belong to this session.' });
			await locals.pb.collection(Collections.SessionPerformance).delete(performanceId);
			return { success: true };
		} catch (err) {
			console.error('Remove Session Player Error:', err);
			return fail(400, { message: 'Failed to remove player from session.' });
		}
	},
	toggleActive: async ({ locals, params }) => {
		if (!locals.user?.admin) {
			return fail(403, { message: 'Only admins can change session status.' });
		}

		try {
			const session = await locals.pb
				.collection(Collections.Session)
				.getOne<SessionResponse>(params.id);
			await locals.pb.collection(Collections.Session).update(params.id, {
				active: !session.active
			});
			return { success: true };
		} catch (err) {
			console.error('Toggle Active Error:', err);
			return fail(500, { message: 'Failed to update session status' });
		}
	},
	adjustBuyIn: async ({ locals, request }) => {
		const formData = await request.formData();
		const performanceId = formData.get('performanceId') as string;
		const delta = parseInt(formData.get('delta') as string);

		try {
			const perf = await locals.pb
				.collection(Collections.SessionPerformance)
				.getOne<SessionPerformanceResponse>(performanceId);

			// Optional: verify session is still active
			const session = await locals.pb
				.collection(Collections.Session)
				.getOne<SessionResponse>(perf.session);
			if (!session.active) return fail(400, { message: 'Session is inactive' });

			const newCount = Math.max(0, (perf.buy_in_count || 0) + delta);
			await locals.pb.collection(Collections.SessionPerformance).update(performanceId, {
				buy_in_count: newCount
			});

			return { success: true };
		} catch (err) {
			console.error('Adjust Buy-In Error:', err);
			return fail(500, { message: 'Failed to update buy-in count' });
		}
	},
	updateStack: async ({ locals, request }) => {
		if (!locals.user?.admin) {
			return fail(403, { message: 'Only admins can update ending stacks.' });
		}

		const formData = await request.formData();
		const performanceId = formData.get('performanceId') as string;
		const endingStack = parseInt(formData.get('endingStack') as string);

		try {
			await locals.pb.collection(Collections.SessionPerformance).update(performanceId, {
				ending_stack: endingStack
			});
			return { success: true };
		} catch (err) {
			console.error('Update Stack Error:', err);
			return fail(500, { message: 'Failed to update ending stack' });
		}
	}
};
