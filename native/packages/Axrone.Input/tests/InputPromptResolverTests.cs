namespace Axrone.Input.Tests;

public class InputPromptResolverTests
{
    [Fact]
    public void Resolves_Keyboard_Mouse_And_Gamepad_Glyphs()
    {
        InputPromptResolver.Resolve("keyboard/Space").Label.Should().Be("Space");
        InputPromptResolver.Resolve("mouse/button/0").Label.Should().Be("LMB");

        InputPromptResolver.Resolve("gamepad/any/south", InputDeviceFamily.Xbox)
            .Should().Be(new InputPromptGlyph(InputDeviceFamily.Xbox, "gamepad/any/south", "A", "xbox_a"));
        InputPromptResolver.Resolve("gamepad/any/south", InputDeviceFamily.PlayStation)
            .Should().Be(new InputPromptGlyph(InputDeviceFamily.PlayStation, "gamepad/any/south", "Cross", "ps_cross"));
        InputPromptResolver.Resolve("gamepad/any/south", InputDeviceFamily.Switch)
            .Should().Be(new InputPromptGlyph(InputDeviceFamily.Switch, "gamepad/any/south", "B", "switch_b"));
    }
}
