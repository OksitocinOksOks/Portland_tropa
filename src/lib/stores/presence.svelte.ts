import type { ProfileId } from '../repositories/profiles.ts'
import { supabase } from '../supabase/client.ts'
import { openChannel } from '../supabase/realtime.ts'
import { profiles } from './profiles.svelte.ts'

// Keys of the channel as they come; the list of participants may arrive later
let present = $state.raw<ProfileId[]>([])
const online = $derived(profiles.participants.map((profile) => profile.id).filter((id) => present.includes(id)))

function syncOnlineProfiles(presence: Record<string, unknown>) {
  present = Object.keys(presence)
}

export function initPresence(profileId: ProfileId) {
  present = []
  // Private: the policies on realtime.messages let in only accounts with a profile
  return openChannel(supabase, 'questroom-table-presence', {
    params: { config: { private: true, presence: { key: profileId } } },
    listen: (channel) => channel.on('presence', { event: 'sync' }, () => syncOnlineProfiles(channel.presenceState())),
    onStatus: (status, channel) => {
      if (status === 'SUBSCRIBED') {
        syncOnlineProfiles(channel.presenceState())
        void channel.track({ profileId }).then((trackStatus) => {
          if (trackStatus === 'ok') syncOnlineProfiles(channel.presenceState())
          else present = present.filter((id) => id !== profileId)
        })
      } else {
        present = []
      }
    },
  })
}

export const presence = {
  get online() {
    return online
  },
}
