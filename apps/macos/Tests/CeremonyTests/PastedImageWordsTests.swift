import AgentKit
import Foundation
import Testing

@testable import Far_Cooler

/// What a pasted image's path and progress go through on this Mac
/// (`ImagePaste.swift`): the path as it is typed into a terminal, the
/// CLI's `sent N/M bytes` lines, and the sentence a failed paste is shown as.
struct PastedImageWordsTests {
    // MARK: The path as typed

    @Test func aPlainPathIsTypedAsItIs() {
        #expect(quoteForPaste("/tmp/shot.png") == "/tmp/shot.png")
        #expect(quoteForPaste("") == "")
    }

    @Test func aPathWithASpaceIsQuoted() {
        #expect(quoteForPaste("/Users/me/Screen Shot.png") == "\"/Users/me/Screen Shot.png\"")
    }

    @Test func aTabOrNewlineInAPathIsQuotedToo() {
        #expect(quoteForPaste("/tmp/a\tb.png") == "\"/tmp/a\tb.png\"")
        #expect(quoteForPaste("/tmp/a\nb.png") == "\"/tmp/a\nb.png\"")
    }

    @Test func theCharactersAShellExpandsAreEscapedInsideTheQuotes() {
        #expect(quoteForPaste("/tmp/$HOME x.png") == "\"/tmp/\\$HOME x.png\"")
        #expect(quoteForPaste("/tmp/`id` x.png") == "\"/tmp/\\`id\\` x.png\"")
        #expect(quoteForPaste("/tmp/a\\b.png") == "\"/tmp/a\\\\b.png\"")
        #expect(quoteForPaste("/tmp/say \"hi\".png") == "\"/tmp/say \\\"hi\\\".png\"")
    }

    @Test func aPathWithAnExpandingCharacterAndNoSpaceIsQuotedOnThatCharacterAlone() {
        #expect(quoteForPaste("/tmp/$HOME.png") == "\"/tmp/\\$HOME.png\"")
        #expect(quoteForPaste("/tmp/`id`.png") == "\"/tmp/\\`id\\`.png\"")
        #expect(quoteForPaste("/tmp/a\\b.png") == "\"/tmp/a\\\\b.png\"")
        #expect(quoteForPaste("/tmp/a\"b.png") == "\"/tmp/a\\\"b.png\"")
    }

    @Test func aSingleQuoteForcesQuotingButIsNotEscaped() {
        // Inside double quotes a single quote means itself.
        #expect(quoteForPaste("/tmp/it's.png") == "\"/tmp/it's.png\"")
    }

    // MARK: Progress

    @Test func aSentLineGivesBytesSentAndTotal() {
        let progress = ImagePasteProcess.progress(in: "sent 262144/1048576 bytes")
        #expect(progress?.0 == 262_144 && progress?.1 == 1_048_576)
    }

    @Test func progressReadsBytesBeyondFourGigabytes() {
        let progress = ImagePasteProcess.progress(in: "sent 5000000000/6000000000 bytes")
        #expect(progress?.0 == 5_000_000_000 && progress?.1 == 6_000_000_000)
    }

    @Test func aLineThatIsNotASentLineHasNoProgress() {
        #expect(ImagePasteProcess.progress(in: "uploading 1/2 bytes") == nil)
        #expect(ImagePasteProcess.progress(in: "") == nil)
        #expect(ImagePasteProcess.progress(in: "send 1/2 bytes") == nil, "five characters in is not the word")
        #expect(ImagePasteProcess.progress(in: "Warning: Permanently added x") == nil)
    }

    @Test func aSentLineWithoutAPairOfNumbersHasNoProgress() {
        #expect(ImagePasteProcess.progress(in: "sent 10 bytes") == nil)
        #expect(ImagePasteProcess.progress(in: "sent a/b bytes") == nil)
        #expect(ImagePasteProcess.progress(in: "sent 1/2/3 bytes") == nil)
        #expect(ImagePasteProcess.progress(in: "sent 1/2") == nil, "no space after the pair")
    }

    // MARK: A failed paste's sentence

    @Test func aCLIThatPredatesTheMethodNamesBothCauses() {
        let said = ImagePasteProcess.message(from: "error: this daemon predates this method")
        #expect(said == "That terminal may have closed, or this runner’s Far Cooler may be too old.")
    }

    @Test func aTooLargeFileSaysSoInTheSharedWords() {
        let said = ImagePasteProcess.message(from: "error: File Size exceeds the limit")
        #expect(said == AgentConversation.refused("file_too_large"))
        #expect(said != ImagePasteProcess.message(from: "something unrelated"))
    }

    @Test func aMissingTerminalSaysItIsNotRunning() {
        #expect(ImagePasteProcess.message(from: "error: terminal t-9 not found") == "That terminal isn’t running anymore.")
    }

    @Test func anythingElseIsSaidAsNotReachingTheRunnerAndNeverAsTheCLIsWords() {
        let raw = "Error: Os { code: 61 } at crates/client/src/lib.rs:88"
        let said = ImagePasteProcess.message(from: raw)
        #expect(said == "Couldn’t reach this runner.")
        #expect(!said.contains("Os"))
    }

    @Test func aDaemonTooOldWinsOverANotFoundInTheSameText() {
        let said = ImagePasteProcess.message(from: "method not found: this daemon predates this method")
        #expect(said == "That terminal may have closed, or this runner’s Far Cooler may be too old.")
    }
}
