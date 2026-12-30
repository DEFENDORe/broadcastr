// Whether an answer says what the one before it said. A page that is told of changes asks again, and mostly hears
// the same: then it keeps what it has, and nothing that hangs on it is asked for or drawn anew.

export const alike = (a: unknown, b: unknown) => a === b || JSON.stringify(a) === JSON.stringify(b)
