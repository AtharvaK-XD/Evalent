// The five interviewers. Each is a person on the interview floor (a Microsoft Rocketbox
// avatar), with their own job and manner. Their personalities live in backend/app/personas.py.

export interface Avatar {
    id: string
    name: string
    /** Their job. */
    title: string
    /** How they run an interview, in a sentence. */
    style: string
    /** One line shown when choosing. */
    note: string
    voice: "male" | "female"
    /** Folder in /people with their model and textures. */
    body: string
}

export const AVATARS: Avatar[] = [
    {
        id: "daniel",
        name: "Daniel",
        title: "Engineering manager",
        style: "Calm and unhurried. Lets a pause sit, and asks what you did yourself.",
        note: "Dark suit, red tie",
        voice: "male",
        body: "Business_Male_01",
    },
    {
        id: "marcus",
        name: "Marcus",
        title: "Staff engineer",
        style: "Direct and a little informal. Wants numbers, trade-offs and what really happened.",
        note: "Goatee, purple shirt",
        voice: "male",
        body: "Business_Male_05",
    },
    {
        id: "amara",
        name: "Amara",
        title: "Talent partner",
        style: "Warm but exacting. Asks for real situations, and notices when you hide behind the team.",
        note: "Black suit, short hair",
        voice: "female",
        body: "Business_Female_01",
    },
    {
        id: "sofia",
        name: "Sofia",
        title: "Product lead",
        style: "Curious and friendly. Asks who it was for and may ask you to say it without jargon.",
        note: "Long brown hair, pinstripe suit",
        voice: "female",
        body: "Business_Female_04",
    },
    {
        id: "arjun",
        name: "Arjun",
        title: "Principal engineer",
        style: "Thorough and precise. Tests your assumptions and asks what breaks first.",
        note: "White shirt, black hair",
        voice: "male",
        body: "Business_Male_06",
    },
]

const STORAGE_KEY = "evalent-interviewer"

export function avatarById(id: string | null | undefined): Avatar {
    return AVATARS.find((a) => a.id === id) ?? AVATARS[0]
}

export function savedAvatar(): Avatar {
    try {
        return avatarById(localStorage.getItem(STORAGE_KEY))
    } catch {
        return AVATARS[0]
    }
}

export function saveAvatar(avatar: Avatar) {
    try {
        localStorage.setItem(STORAGE_KEY, avatar.id)
    } catch {
        // Private browsing: the choice just isn't remembered.
    }
}
