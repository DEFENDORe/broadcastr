# Contributing to broadcastr

Thanks for helping. Bug reports, ideas and pull requests are all welcome.

## Reporting a bug

Open an issue and include:

- what you did, what you expected, and what happened instead;
- the device and browser or app you watched on, and how you run the server (Docker, desktop app, Node.js) and its version (**Settings → Updates**);
- for playback problems, what **Activity** says about the stream, and the relevant lines of the server log (**Activity → Right now**, or `logs/server.log` in the data folder).

Please leave out your provider's address, usernames, passwords and anything else private, and check log lines for them before you paste. Security problems go to [SECURITY.md](SECURITY.md), not to an issue.

## Making a change

1. Read [docs/development.md](docs/development.md) to get set up, and [AGENTS.md](AGENTS.md) for the map of the code and its rules.
2. For anything large, open an issue first, so we can agree on the approach.
3. Keep a pull request to one change, with a test for any change to the server.
4. Before you open it, run:

   ```sh
   npm run typecheck
   npm run lint
   npm run build
   npm test
   ```

## License

broadcastr is under the [GNU GPL, version 3 or later](LICENSE). By sending a change you agree that it is yours to give and that it is published under the same license. You keep the copyright to it.

## Style

- TypeScript in strict mode. No semicolons, single quotes, two-space indent, a space before a function's parentheses.
- Every file starts with a comment saying what it is for. Comments explain why, in plain words.
- Text people see is plain language: say what happened and what to do next.
- Few dependencies, on purpose. Don't add one for something a few lines can do.

The full rules, including the security rules every change has to follow, are in [AGENTS.md](AGENTS.md#rules).
