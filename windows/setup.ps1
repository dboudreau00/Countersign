#Requires -Version 5.1
<#
.SYNOPSIS
  Setup window for the Countersign Windows service.

.DESCRIPTION
  Pick the AI provider and model, paste the API key, choose who can reach the service, then
  Install or Update. The window runs install.ps1 in this process, on a background runspace,
  with those settings, so it does exactly what install.ps1 documents and the key never
  appears on a command line. The key goes to %ProgramData%\Countersign\service.env and is
  never shown again: leave the field blank to keep the saved one.

  Double-click setup.cmd, or run this script. It asks for administrator rights. The window
  uses Countersign's own colors and follows the Windows light or dark app setting.
#>
[CmdletBinding()]
param()
$ErrorActionPreference = 'Stop'

$InstallScript = Join-Path $PSScriptRoot 'install.ps1'
$EnvFile = Join-Path $env:ProgramData 'Countersign\service.env'
$ServiceName = 'Countersign'
# the first model of each provider is the engine's default
$Providers = [ordered]@{
  claude = @{ Name = 'Claude'; KeyName = 'Anthropic API key'
              Models = @('claude-sonnet-5-5', 'claude-sonnet-5-6', 'claude-opus-5-6', 'claude-haiku-5-5') }
  gemini = @{ Name = 'Gemini'; KeyName = 'Gemini API key'
              Models = @('gemini-flash-latest', 'gemini-3.8-flash', 'gemini-3.5-flash-lite') }
}
$Loopback = @('127.0.0.1', '::1', 'localhost')
# the web app's tokens (index.html :root and its dark block), plus hover shades
$Palettes = @{
  light = [ordered]@{ Bg = '#F6F5F1'; Surface = '#FFFFFF'; Surface2 = '#F0EFEA'; Line = '#E3E1DA'; LineStrong = '#CFCCC3'; Control = '#8F8C83'
    Ink = '#181816'; Muted = '#5E5C55'; Subtle = '#6F6C64'; Accent = '#1C6848'; AccentHover = '#16573B'; AccentSoft = '#DFEEE5'
    OnAccent = '#FFFFFF'; Warn = '#925508'; WarnSoft = '#FAEED6'; Danger = '#B4342A'; DangerSoft = '#F9E4E1' }
  dark  = [ordered]@{ Bg = '#111110'; Surface = '#191917'; Surface2 = '#22221F'; Line = '#2E2E2A'; LineStrong = '#45453F'; Control = '#716E66'
    Ink = '#ECEAE4'; Muted = '#ABA8A0'; Subtle = '#938F87'; Accent = '#60BE90'; AccentHover = '#79CCA3'; AccentSoft = '#1B3227'
    OnAccent = '#0A1C13'; Warn = '#E6AC54'; WarnSoft = '#362914'; Danger = '#EC7268'; DangerSoft = '#3C1C1A' }
}
# the logo's ink: heavy where it pools at the turn, lighter along the flick (docs\brand\make-logo.js)
$LogoInk = @{ light = @('#103D2A', '#1C6848', '#3A9468'); dark = @('#3E9A6E', '#60BE90', '#93DBB6') }
$BrandDir = Join-Path (Split-Path -Parent $PSScriptRoot) 'docs\brand'
# Lucide icons, as in the web app (24 x 24, stroked)
$Icons = @{
  circleCheck = 'M12,2 A10,10 0 1 0 12,22 A10,10 0 1 0 12,2 Z M9,12 L11,14 L15,10'
  alert       = 'M21.73,18 L13.73,4 A2,2 0 0 0 10.25,4 L2.25,18 A2,2 0 0 0 4,21 H20 A2,2 0 0 0 21.73,18 Z M12,9 V13 M12,17 H12.01'
  info        = 'M12,2 A10,10 0 1 0 12,22 A10,10 0 1 0 12,2 Z M12,16 V12 M12,8 H12.01'
  shieldCheck = 'M20,13 C20,18 16.5,20.5 12.34,21.95 A1,1 0 0 1 11.67,21.94 C7.5,20.5 4,18 4,13 V6 A1,1 0 0 1 5,5 C7,5 9.5,3.8 11.24,2.28 A1.17,1.17 0 0 1 12.76,2.28 C14.51,3.81 17,5 19,5 A1,1 0 0 1 20,6 Z M9,12 L11,14 L15,10'
}

$SetupXaml = @'
<Window xmlns="http://schemas.microsoft.com/winfx/2006/xaml/presentation"
        xmlns:x="http://schemas.microsoft.com/winfx/2006/xaml"
        Title="Countersign Setup" Width="672" SizeToContent="Height"
        WindowStyle="None" AllowsTransparency="True" Background="Transparent"
        ResizeMode="CanMinimize" WindowStartupLocation="CenterScreen"
        UseLayoutRounding="True" SnapsToDevicePixels="True" TextOptions.TextFormattingMode="Display"
        FontFamily="Segoe UI" FontSize="13">
  <Window.Resources>
<!--BRUSHES-->
    <FontFamily x:Key="Mono">Cascadia Mono, Consolas</FontFamily>
    <FontFamily x:Key="Glyphs">Segoe Fluent Icons, Segoe MDL2 Assets</FontFamily>

    <Style x:Key="Ic" TargetType="Path">
      <Setter Property="Stroke" Value="{Binding Path=(TextElement.Foreground), RelativeSource={RelativeSource Self}}"/>
      <Setter Property="StrokeThickness" Value="2"/>
      <Setter Property="StrokeStartLineCap" Value="Round"/>
      <Setter Property="StrokeEndLineCap" Value="Round"/>
      <Setter Property="StrokeLineJoin" Value="Round"/>
    </Style>
    <Style x:Key="Label" TargetType="TextBlock">
      <Setter Property="FontWeight" Value="SemiBold"/>
      <Setter Property="FontSize" Value="12.5"/>
      <Setter Property="Margin" Value="0,0,0,8"/>
    </Style>
    <Style x:Key="Hint" TargetType="TextBlock">
      <Setter Property="Foreground" Value="{StaticResource Muted}"/>
      <Setter Property="FontSize" Value="12"/>
      <Setter Property="TextWrapping" Value="Wrap"/>
    </Style>

    <Style x:Key="Btn" TargetType="Button">
      <Setter Property="Foreground" Value="{StaticResource Ink}"/>
      <Setter Property="Background" Value="{StaticResource Surface}"/>
      <Setter Property="BorderBrush" Value="{StaticResource Line}"/>
      <Setter Property="Height" Value="34"/>
      <Setter Property="Padding" Value="14,0"/>
      <Setter Property="FontWeight" Value="SemiBold"/>
      <Setter Property="Cursor" Value="Hand"/>
      <Setter Property="FocusVisualStyle" Value="{x:Null}"/>
      <Setter Property="Template">
        <Setter.Value>
          <ControlTemplate TargetType="Button">
            <Border x:Name="Bd" Background="{TemplateBinding Background}" BorderBrush="{TemplateBinding BorderBrush}"
                    BorderThickness="1" CornerRadius="8" Padding="{TemplateBinding Padding}">
              <ContentPresenter HorizontalAlignment="Center" VerticalAlignment="Center"/>
            </Border>
            <ControlTemplate.Triggers>
              <Trigger Property="IsMouseOver" Value="True">
                <Setter TargetName="Bd" Property="Background" Value="{StaticResource Surface2}"/>
                <Setter TargetName="Bd" Property="BorderBrush" Value="{StaticResource LineStrong}"/>
              </Trigger>
              <Trigger Property="IsPressed" Value="True">
                <Setter TargetName="Bd" Property="BorderBrush" Value="{StaticResource Subtle}"/>
              </Trigger>
              <Trigger Property="IsKeyboardFocused" Value="True">
                <Setter TargetName="Bd" Property="BorderBrush" Value="{StaticResource Accent}"/>
              </Trigger>
              <Trigger Property="IsEnabled" Value="False">
                <Setter Property="Opacity" Value="0.45"/>
              </Trigger>
            </ControlTemplate.Triggers>
          </ControlTemplate>
        </Setter.Value>
      </Setter>
    </Style>

    <Style x:Key="BtnPrimary" TargetType="Button" BasedOn="{StaticResource Btn}">
      <Setter Property="Foreground" Value="{StaticResource OnAccent}"/>
      <Setter Property="Background" Value="{StaticResource Accent}"/>
      <Setter Property="Padding" Value="22,0"/>
      <Setter Property="Template">
        <Setter.Value>
          <ControlTemplate TargetType="Button">
            <Grid>
              <Border x:Name="Ring" Margin="-3" CornerRadius="11" BorderBrush="{StaticResource AccentSoft}" BorderThickness="3" Visibility="Collapsed"/>
              <Border x:Name="Bd" Background="{TemplateBinding Background}" CornerRadius="8" Padding="{TemplateBinding Padding}">
                <ContentPresenter HorizontalAlignment="Center" VerticalAlignment="Center"/>
              </Border>
            </Grid>
            <ControlTemplate.Triggers>
              <Trigger Property="IsMouseOver" Value="True">
                <Setter TargetName="Bd" Property="Background" Value="{StaticResource AccentHover}"/>
              </Trigger>
              <Trigger Property="IsKeyboardFocused" Value="True">
                <Setter TargetName="Ring" Property="Visibility" Value="Visible"/>
              </Trigger>
              <Trigger Property="IsEnabled" Value="False">
                <Setter Property="Opacity" Value="0.5"/>
              </Trigger>
            </ControlTemplate.Triggers>
          </ControlTemplate>
        </Setter.Value>
      </Setter>
    </Style>

    <Style x:Key="Chrome" TargetType="Button">
      <Setter Property="Foreground" Value="{StaticResource Muted}"/>
      <Setter Property="Width" Value="40"/>
      <Setter Property="Height" Value="32"/>
      <Setter Property="FontFamily" Value="{StaticResource Glyphs}"/>
      <Setter Property="FontSize" Value="10"/>
      <Setter Property="FocusVisualStyle" Value="{x:Null}"/>
      <Setter Property="Template">
        <Setter.Value>
          <ControlTemplate TargetType="Button">
            <Border x:Name="Bd" Background="Transparent" CornerRadius="6">
              <ContentPresenter HorizontalAlignment="Center" VerticalAlignment="Center"/>
            </Border>
            <ControlTemplate.Triggers>
              <Trigger Property="IsMouseOver" Value="True">
                <Setter TargetName="Bd" Property="Background" Value="{StaticResource Surface2}"/>
                <Setter Property="Foreground" Value="{StaticResource Ink}"/>
              </Trigger>
              <Trigger Property="IsEnabled" Value="False">
                <Setter Property="Opacity" Value="0.4"/>
              </Trigger>
            </ControlTemplate.Triggers>
          </ControlTemplate>
        </Setter.Value>
      </Setter>
    </Style>
    <Style x:Key="ChromeClose" TargetType="Button" BasedOn="{StaticResource Chrome}">
      <Setter Property="Template">
        <Setter.Value>
          <ControlTemplate TargetType="Button">
            <Border x:Name="Bd" Background="Transparent" CornerRadius="6">
              <ContentPresenter HorizontalAlignment="Center" VerticalAlignment="Center"/>
            </Border>
            <ControlTemplate.Triggers>
              <Trigger Property="IsMouseOver" Value="True">
                <Setter TargetName="Bd" Property="Background" Value="{StaticResource Danger}"/>
                <Setter Property="Foreground" Value="White"/>
              </Trigger>
              <Trigger Property="IsEnabled" Value="False">
                <Setter Property="Opacity" Value="0.4"/>
              </Trigger>
            </ControlTemplate.Triggers>
          </ControlTemplate>
        </Setter.Value>
      </Setter>
    </Style>

    <Style x:Key="Link" TargetType="Button">
      <Setter Property="Foreground" Value="{StaticResource Accent}"/>
      <Setter Property="FontWeight" Value="SemiBold"/>
      <Setter Property="FontSize" Value="12"/>
      <Setter Property="Cursor" Value="Hand"/>
      <Setter Property="FocusVisualStyle" Value="{x:Null}"/>
      <Setter Property="Template">
        <Setter.Value>
          <ControlTemplate TargetType="Button">
            <Border x:Name="Bd" Background="Transparent" Padding="2,1">
              <ContentPresenter VerticalAlignment="Center"/>
            </Border>
            <ControlTemplate.Triggers>
              <Trigger Property="IsMouseOver" Value="True">
                <Setter Property="Opacity" Value="0.75"/>
              </Trigger>
            </ControlTemplate.Triggers>
          </ControlTemplate>
        </Setter.Value>
      </Setter>
    </Style>

    <Style x:Key="Tile" TargetType="RadioButton">
      <Setter Property="Foreground" Value="{StaticResource Ink}"/>
      <Setter Property="Cursor" Value="Hand"/>
      <Setter Property="FocusVisualStyle" Value="{x:Null}"/>
      <Setter Property="Template">
        <Setter.Value>
          <ControlTemplate TargetType="RadioButton">
            <Border x:Name="Bd" Background="{StaticResource Surface}" BorderBrush="{StaticResource Line}"
                    BorderThickness="1.5" CornerRadius="10" Padding="14,12">
              <Grid>
                <ContentPresenter/>
                <Border x:Name="Badge" Width="18" Height="18" CornerRadius="9" Background="{StaticResource Accent}"
                        HorizontalAlignment="Right" VerticalAlignment="Top" Visibility="Collapsed">
                  <Path Data="M5,9.2 L7.8,12 L13,6.6" Stroke="{StaticResource OnAccent}" StrokeThickness="2"
                        StrokeStartLineCap="Round" StrokeEndLineCap="Round" StrokeLineJoin="Round"/>
                </Border>
              </Grid>
            </Border>
            <ControlTemplate.Triggers>
              <Trigger Property="IsMouseOver" Value="True">
                <Setter TargetName="Bd" Property="BorderBrush" Value="{StaticResource LineStrong}"/>
              </Trigger>
              <Trigger Property="IsChecked" Value="True">
                <Setter TargetName="Bd" Property="BorderBrush" Value="{StaticResource Accent}"/>
                <Setter TargetName="Bd" Property="Background" Value="{StaticResource AccentSoft}"/>
                <Setter TargetName="Badge" Property="Visibility" Value="Visible"/>
              </Trigger>
              <Trigger Property="IsKeyboardFocused" Value="True">
                <Setter TargetName="Bd" Property="BorderBrush" Value="{StaticResource Accent}"/>
              </Trigger>
              <Trigger Property="IsEnabled" Value="False">
                <Setter Property="Opacity" Value="0.5"/>
              </Trigger>
            </ControlTemplate.Triggers>
          </ControlTemplate>
        </Setter.Value>
      </Setter>
    </Style>

    <Style x:Key="Chip" TargetType="RadioButton">
      <Setter Property="Foreground" Value="{StaticResource Muted}"/>
      <Setter Property="FontSize" Value="11.5"/>
      <Setter Property="Margin" Value="0,0,6,6"/>
      <Setter Property="Cursor" Value="Hand"/>
      <Setter Property="FocusVisualStyle" Value="{x:Null}"/>
      <Setter Property="Template">
        <Setter.Value>
          <ControlTemplate TargetType="RadioButton">
            <Border x:Name="Bd" Background="{StaticResource Surface2}" BorderBrush="{StaticResource Surface2}"
                    BorderThickness="1" CornerRadius="12" Padding="10,3,10,4">
              <ContentPresenter VerticalAlignment="Center"/>
            </Border>
            <ControlTemplate.Triggers>
              <Trigger Property="IsMouseOver" Value="True">
                <Setter TargetName="Bd" Property="BorderBrush" Value="{StaticResource LineStrong}"/>
                <Setter Property="Foreground" Value="{StaticResource Ink}"/>
              </Trigger>
              <Trigger Property="IsChecked" Value="True">
                <Setter TargetName="Bd" Property="Background" Value="{StaticResource AccentSoft}"/>
                <Setter TargetName="Bd" Property="BorderBrush" Value="{StaticResource Accent}"/>
                <Setter Property="Foreground" Value="{StaticResource Accent}"/>
              </Trigger>
            </ControlTemplate.Triggers>
          </ControlTemplate>
        </Setter.Value>
      </Setter>
    </Style>

    <Style x:Key="Field" TargetType="TextBox">
      <Setter Property="Foreground" Value="{StaticResource Ink}"/>
      <Setter Property="Background" Value="{StaticResource Surface}"/>
      <Setter Property="BorderBrush" Value="{StaticResource Control}"/>
      <Setter Property="CaretBrush" Value="{StaticResource Ink}"/>
      <Setter Property="SelectionBrush" Value="{StaticResource Accent}"/>
      <Setter Property="Height" Value="38"/>
      <Setter Property="Padding" Value="12,0"/>
      <Setter Property="VerticalContentAlignment" Value="Center"/>
      <Setter Property="FocusVisualStyle" Value="{x:Null}"/>
      <Setter Property="Template">
        <Setter.Value>
          <ControlTemplate TargetType="TextBox">
            <Grid>
              <Border x:Name="Ring" Margin="-3" CornerRadius="11" BorderBrush="{StaticResource AccentSoft}" BorderThickness="3" Visibility="Collapsed"/>
              <Border x:Name="Bd" Background="{TemplateBinding Background}" BorderBrush="{TemplateBinding BorderBrush}" BorderThickness="1" CornerRadius="8">
                <ScrollViewer x:Name="PART_ContentHost" Margin="{TemplateBinding Padding}" VerticalAlignment="Center" Focusable="False"
                              HorizontalScrollBarVisibility="Hidden" VerticalScrollBarVisibility="Hidden"/>
              </Border>
            </Grid>
            <ControlTemplate.Triggers>
              <Trigger Property="IsMouseOver" Value="True">
                <Setter TargetName="Bd" Property="BorderBrush" Value="{StaticResource LineStrong}"/>
              </Trigger>
              <Trigger Property="IsKeyboardFocusWithin" Value="True">
                <Setter TargetName="Bd" Property="BorderBrush" Value="{StaticResource Accent}"/>
                <Setter TargetName="Ring" Property="Visibility" Value="Visible"/>
              </Trigger>
              <Trigger Property="IsEnabled" Value="False">
                <Setter Property="Opacity" Value="0.5"/>
              </Trigger>
            </ControlTemplate.Triggers>
          </ControlTemplate>
        </Setter.Value>
      </Setter>
    </Style>

    <Style x:Key="Secret" TargetType="PasswordBox">
      <Setter Property="Foreground" Value="{StaticResource Ink}"/>
      <Setter Property="Background" Value="{StaticResource Surface}"/>
      <Setter Property="BorderBrush" Value="{StaticResource Control}"/>
      <Setter Property="CaretBrush" Value="{StaticResource Ink}"/>
      <Setter Property="SelectionBrush" Value="{StaticResource Accent}"/>
      <Setter Property="PasswordChar" Value="&#x2022;"/>
      <Setter Property="Height" Value="38"/>
      <Setter Property="Padding" Value="38,0,44,0"/>
      <Setter Property="VerticalContentAlignment" Value="Center"/>
      <Setter Property="FocusVisualStyle" Value="{x:Null}"/>
      <Setter Property="Template">
        <Setter.Value>
          <ControlTemplate TargetType="PasswordBox">
            <Grid>
              <Border x:Name="Ring" Margin="-3" CornerRadius="11" BorderBrush="{StaticResource AccentSoft}" BorderThickness="3" Visibility="Collapsed"/>
              <Border x:Name="Bd" Background="{TemplateBinding Background}" BorderBrush="{TemplateBinding BorderBrush}" BorderThickness="1" CornerRadius="8">
                <ScrollViewer x:Name="PART_ContentHost" Margin="{TemplateBinding Padding}" VerticalAlignment="Center" Focusable="False"
                              HorizontalScrollBarVisibility="Hidden" VerticalScrollBarVisibility="Hidden"/>
              </Border>
            </Grid>
            <ControlTemplate.Triggers>
              <Trigger Property="IsMouseOver" Value="True">
                <Setter TargetName="Bd" Property="BorderBrush" Value="{StaticResource LineStrong}"/>
              </Trigger>
              <Trigger Property="IsKeyboardFocusWithin" Value="True">
                <Setter TargetName="Bd" Property="BorderBrush" Value="{StaticResource Accent}"/>
                <Setter TargetName="Ring" Property="Visibility" Value="Visible"/>
              </Trigger>
              <Trigger Property="IsEnabled" Value="False">
                <Setter Property="Opacity" Value="0.5"/>
              </Trigger>
            </ControlTemplate.Triggers>
          </ControlTemplate>
        </Setter.Value>
      </Setter>
    </Style>

    <Style x:Key="LogBox" TargetType="TextBox">
      <Setter Property="Foreground" Value="{StaticResource Muted}"/>
      <Setter Property="FontFamily" Value="{StaticResource Mono}"/>
      <Setter Property="FontSize" Value="11.5"/>
      <Setter Property="IsReadOnly" Value="True"/>
      <Setter Property="TextWrapping" Value="Wrap"/>
      <Setter Property="SelectionBrush" Value="{StaticResource Accent}"/>
      <Setter Property="VerticalScrollBarVisibility" Value="Auto"/>
      <Setter Property="FocusVisualStyle" Value="{x:Null}"/>
      <Setter Property="Template">
        <Setter.Value>
          <ControlTemplate TargetType="TextBox">
            <ScrollViewer x:Name="PART_ContentHost" Focusable="False"/>
          </ControlTemplate>
        </Setter.Value>
      </Setter>
    </Style>

    <Style x:Key="Switch" TargetType="CheckBox">
      <Setter Property="Foreground" Value="{StaticResource Ink}"/>
      <Setter Property="Cursor" Value="Hand"/>
      <Setter Property="FocusVisualStyle" Value="{x:Null}"/>
      <Setter Property="Template">
        <Setter.Value>
          <ControlTemplate TargetType="CheckBox">
            <StackPanel Orientation="Horizontal" Background="Transparent">
              <Grid Width="38" Height="22" VerticalAlignment="Center">
                <Border x:Name="Track" CornerRadius="11" Background="{StaticResource Surface2}" BorderBrush="{StaticResource LineStrong}" BorderThickness="1"/>
                <Ellipse x:Name="Thumb" Width="14" Height="14" Fill="{StaticResource Muted}" HorizontalAlignment="Left" Margin="4,0,0,0"/>
              </Grid>
              <ContentPresenter Margin="10,0,0,0" VerticalAlignment="Center"/>
            </StackPanel>
            <ControlTemplate.Triggers>
              <Trigger Property="IsMouseOver" Value="True">
                <Setter TargetName="Track" Property="BorderBrush" Value="{StaticResource Subtle}"/>
              </Trigger>
              <Trigger Property="IsChecked" Value="True">
                <Setter TargetName="Track" Property="Background" Value="{StaticResource Accent}"/>
                <Setter TargetName="Track" Property="BorderBrush" Value="{StaticResource Accent}"/>
                <Setter TargetName="Thumb" Property="Fill" Value="{StaticResource OnAccent}"/>
                <Setter TargetName="Thumb" Property="HorizontalAlignment" Value="Right"/>
                <Setter TargetName="Thumb" Property="Margin" Value="0,0,4,0"/>
              </Trigger>
              <Trigger Property="IsKeyboardFocused" Value="True">
                <Setter TargetName="Track" Property="BorderBrush" Value="{StaticResource Accent}"/>
              </Trigger>
              <Trigger Property="IsEnabled" Value="False">
                <Setter Property="Opacity" Value="0.45"/>
              </Trigger>
            </ControlTemplate.Triggers>
          </ControlTemplate>
        </Setter.Value>
      </Setter>
    </Style>

    <Style TargetType="ScrollBar">
      <Setter Property="Width" Value="8"/>
      <Setter Property="MinWidth" Value="8"/>
      <Setter Property="Template">
        <Setter.Value>
          <ControlTemplate TargetType="ScrollBar">
            <Track x:Name="PART_Track" IsDirectionReversed="True">
              <Track.Thumb>
                <Thumb>
                  <Thumb.Template>
                    <ControlTemplate TargetType="Thumb">
                      <Border CornerRadius="3" Background="{StaticResource LineStrong}" Margin="2,0"/>
                    </ControlTemplate>
                  </Thumb.Template>
                </Thumb>
              </Track.Thumb>
            </Track>
          </ControlTemplate>
        </Setter.Value>
      </Setter>
    </Style>
  </Window.Resources>

  <Grid Margin="16">
    <Border CornerRadius="12" Background="{StaticResource Bg}">
      <Border.Effect>
        <DropShadowEffect BlurRadius="30" ShadowDepth="8" Direction="270" Color="Black" Opacity="__SHADOW__"/>
      </Border.Effect>
    </Border>
    <Border CornerRadius="12" Background="{StaticResource Bg}" BorderBrush="{StaticResource Line}" BorderThickness="1"
            TextElement.Foreground="{StaticResource Ink}">
      <Grid>
        <Grid.RowDefinitions>
          <RowDefinition Height="Auto"/>
          <RowDefinition Height="Auto"/>
          <RowDefinition Height="Auto"/>
          <RowDefinition Height="Auto"/>
        </Grid.RowDefinitions>

        <Grid x:Name="TitleBar" Height="58" Background="Transparent">
          <StackPanel Orientation="Horizontal" VerticalAlignment="Center" Margin="20,0,0,0">
<!--MARK-->
            <TextBlock Text="Countersign" FontSize="16" FontWeight="SemiBold" Margin="10,0,0,1" VerticalAlignment="Center"/>
            <Border Width="1" Height="16" Background="{StaticResource LineStrong}" Margin="12,0" VerticalAlignment="Center"/>
            <TextBlock Text="Service setup" Foreground="{StaticResource Muted}" VerticalAlignment="Center"/>
          </StackPanel>
          <StackPanel Orientation="Horizontal" HorizontalAlignment="Right" VerticalAlignment="Center" Margin="0,0,10,0">
            <Border x:Name="StatusPill" CornerRadius="11" Padding="10,3,11,4" Margin="0,0,10,0" VerticalAlignment="Center">
              <StackPanel Orientation="Horizontal">
                <Ellipse x:Name="StatusDot" Width="7" Height="7" VerticalAlignment="Center" Margin="0,1,7,0"/>
                <TextBlock x:Name="StatusText" FontSize="12" FontWeight="SemiBold" VerticalAlignment="Center"/>
              </StackPanel>
            </Border>
            <Button x:Name="MinBtn" Style="{StaticResource Chrome}" Content="&#xE921;" ToolTip="Minimize"/>
            <Button x:Name="CloseX" Style="{StaticResource ChromeClose}" Content="&#xE8BB;" ToolTip="Close"/>
          </StackPanel>
        </Grid>

        <StackPanel Grid.Row="1" Margin="24,2,24,24">
          <TextBlock Style="{StaticResource Label}" Text="AI provider"/>
          <UniformGrid Columns="2">
            <RadioButton x:Name="ProvClaude" GroupName="provider" Style="{StaticResource Tile}" Margin="0,0,6,0">
              <StackPanel Margin="2,0,22,0" VerticalAlignment="Center">
                <TextBlock Text="Claude" FontSize="14" FontWeight="SemiBold"/>
                <TextBlock Text="Anthropic" Style="{StaticResource Hint}" Margin="0,1,0,0"/>
              </StackPanel>
            </RadioButton>
            <RadioButton x:Name="ProvGemini" GroupName="provider" Style="{StaticResource Tile}" Margin="6,0,0,0">
              <StackPanel Margin="2,0,22,0" VerticalAlignment="Center">
                <TextBlock Text="Gemini" FontSize="14" FontWeight="SemiBold"/>
                <TextBlock Text="Google" Style="{StaticResource Hint}" Margin="0,1,0,0"/>
              </StackPanel>
            </RadioButton>
          </UniformGrid>

          <TextBlock Style="{StaticResource Label}" Text="Model" Margin="0,22,0,8"/>
          <TextBox x:Name="Model" Style="{StaticResource Field}" FontFamily="{StaticResource Mono}" FontSize="12.5"/>
          <WrapPanel x:Name="ModelChips" Margin="0,10,0,0"/>

          <TextBlock x:Name="KeyLabel" Style="{StaticResource Label}" Text="API key" Margin="0,14,0,8"/>
          <Grid>
            <PasswordBox x:Name="KeyBox" Style="{StaticResource Secret}"/>
            <TextBox x:Name="KeyPlain" Style="{StaticResource Field}" Padding="38,0,44,0" FontFamily="{StaticResource Mono}" FontSize="12.5" Visibility="Collapsed"/>
            <Viewbox Width="15" Height="15" HorizontalAlignment="Left" Margin="14,0,0,0" IsHitTestVisible="False" TextElement.Foreground="{StaticResource Subtle}">
              <Canvas Width="24" Height="24"><Path Style="{StaticResource Ic}" Data="M5,11 H19 A2,2 0 0 1 21,13 V20 A2,2 0 0 1 19,22 H5 A2,2 0 0 1 3,20 V13 A2,2 0 0 1 5,11 Z M7,11 V7 A5,5 0 0 1 17,7 V11"/></Canvas>
            </Viewbox>
            <Button x:Name="KeyEye" Style="{StaticResource Chrome}" HorizontalAlignment="Right" Margin="0,0,4,0" Width="34" Height="30" ToolTip="Show the key">
              <Viewbox Width="16" Height="16">
                <Canvas Width="24" Height="24">
                  <Path Style="{StaticResource Ic}" Data="M2.062,12.348 A1,1 0 0 1 2.062,11.652 A10.75,10.75 0 0 1 21.938,11.652 A1,1 0 0 1 21.938,12.348 A10.75,10.75 0 0 1 2.062,12.348 Z M12,9 A3,3 0 1 0 12,15 A3,3 0 1 0 12,9 Z"/>
                  <Path x:Name="KeyEyeSlash" Style="{StaticResource Ic}" Data="M3,3 L21,21" Visibility="Collapsed"/>
                </Canvas>
              </Viewbox>
            </Button>
          </Grid>
          <StackPanel Orientation="Horizontal" Margin="2,9,0,0">
            <Viewbox Width="14" Height="14" Margin="0,0,7,0" VerticalAlignment="Center">
              <Canvas Width="24" Height="24"><Path x:Name="KeyHintIcon" Style="{StaticResource Ic}"/></Canvas>
            </Viewbox>
            <TextBlock x:Name="KeyHint" Style="{StaticResource Hint}" VerticalAlignment="Center"/>
          </StackPanel>

          <TextBlock Style="{StaticResource Label}" Text="Access" Margin="0,22,0,8"/>
          <UniformGrid Columns="2">
            <RadioButton x:Name="AccessLocal" GroupName="access" Style="{StaticResource Tile}" Margin="0,0,6,0">
              <Grid>
                <Grid.ColumnDefinitions><ColumnDefinition Width="Auto"/><ColumnDefinition Width="*"/></Grid.ColumnDefinitions>
                <Border Width="36" Height="36" CornerRadius="9" Background="{StaticResource Surface2}" TextElement.Foreground="{StaticResource Muted}">
                  <Viewbox Width="18" Height="18"><Canvas Width="24" Height="24"><Path Style="{StaticResource Ic}" Data="M4,3 H20 A2,2 0 0 1 22,5 V15 A2,2 0 0 1 20,17 H4 A2,2 0 0 1 2,15 V5 A2,2 0 0 1 4,3 Z M8,21 H16 M12,17 V21"/></Canvas></Viewbox>
                </Border>
                <StackPanel Grid.Column="1" Margin="12,0,22,0" VerticalAlignment="Center">
                  <TextBlock Text="This computer" FontSize="14" FontWeight="SemiBold"/>
                  <TextBlock Text="Only this PC, at 127.0.0.1" Style="{StaticResource Hint}" Margin="0,1,0,0"/>
                </StackPanel>
              </Grid>
            </RadioButton>
            <RadioButton x:Name="AccessTeam" GroupName="access" Style="{StaticResource Tile}" Margin="6,0,0,0">
              <Grid>
                <Grid.ColumnDefinitions><ColumnDefinition Width="Auto"/><ColumnDefinition Width="*"/></Grid.ColumnDefinitions>
                <Border Width="36" Height="36" CornerRadius="9" Background="{StaticResource Surface2}" TextElement.Foreground="{StaticResource Muted}">
                  <Viewbox Width="18" Height="18"><Canvas Width="24" Height="24"><Path Style="{StaticResource Ic}" Data="M16,21 V19 A4,4 0 0 0 12,15 H6 A4,4 0 0 0 2,19 V21 M9,3 A4,4 0 1 0 9,11 A4,4 0 1 0 9,3 Z M22,21 V19 A4,4 0 0 0 19,15.13 M16,3.13 A4,4 0 0 1 16,10.88"/></Canvas></Viewbox>
                </Border>
                <StackPanel Grid.Column="1" Margin="12,0,22,0" VerticalAlignment="Center">
                  <TextBlock Text="Team network" FontSize="14" FontWeight="SemiBold"/>
                  <TextBlock x:Name="TeamCaption" Style="{StaticResource Hint}" Margin="0,1,0,0"/>
                </StackPanel>
              </Grid>
            </RadioButton>
          </UniformGrid>

          <Grid Margin="0,18,0,0">
            <Grid.ColumnDefinitions><ColumnDefinition Width="Auto"/><ColumnDefinition Width="*"/></Grid.ColumnDefinitions>
            <StackPanel>
              <TextBlock Style="{StaticResource Label}" Text="Port"/>
              <TextBox x:Name="Port" Style="{StaticResource Field}" Width="110" FontFamily="{StaticResource Mono}" FontSize="12.5" MaxLength="5"/>
            </StackPanel>
            <CheckBox x:Name="Firewall" Grid.Column="1" Style="{StaticResource Switch}" VerticalAlignment="Bottom" Margin="24,0,0,8"
                      Content="Open the port in Windows Firewall (Domain and Private networks)"/>
          </Grid>

          <Border x:Name="Banner" CornerRadius="10" Padding="14,12" Margin="0,22,0,0" Visibility="Collapsed">
            <Grid>
              <Grid.ColumnDefinitions><ColumnDefinition Width="Auto"/><ColumnDefinition Width="*"/><ColumnDefinition Width="Auto"/></Grid.ColumnDefinitions>
              <Viewbox Width="18" Height="18" VerticalAlignment="Top" Margin="0,1,11,0">
                <Canvas Width="24" Height="24"><Path x:Name="BannerIcon" Style="{StaticResource Ic}"/></Canvas>
              </Viewbox>
              <StackPanel Grid.Column="1">
                <TextBlock x:Name="BannerTitle" FontWeight="SemiBold" TextWrapping="Wrap"/>
                <TextBlock x:Name="BannerBody" Style="{StaticResource Hint}" Margin="0,3,0,0"/>
              </StackPanel>
              <Button x:Name="DetailsBtn" Grid.Column="2" Style="{StaticResource Link}" Content="Details" VerticalAlignment="Top" Margin="12,1,0,0"/>
            </Grid>
          </Border>
          <Border x:Name="LogPanel" CornerRadius="8" Background="{StaticResource Surface2}" Margin="0,10,0,0" Padding="12,10,4,10" Visibility="Collapsed">
            <TextBox x:Name="Log" Style="{StaticResource LogBox}" Height="150"/>
          </Border>
        </StackPanel>

        <Border x:Name="Progress" Grid.Row="2" Height="3" Background="{StaticResource AccentSoft}" ClipToBounds="True" Visibility="Hidden">
          <Rectangle Width="160" HorizontalAlignment="Left" Fill="{StaticResource Accent}">
            <Rectangle.RenderTransform><TranslateTransform x:Name="ProgressMove" X="-160"/></Rectangle.RenderTransform>
          </Rectangle>
        </Border>

        <Border Grid.Row="3" Background="{StaticResource Surface}" BorderBrush="{StaticResource Line}" BorderThickness="0,1,0,0"
                CornerRadius="0,0,11,11" Padding="16,12">
          <DockPanel LastChildFill="False">
            <StackPanel DockPanel.Dock="Right" Orientation="Horizontal">
              <Button x:Name="CloseBtn" Style="{StaticResource Btn}" Content="Close" Margin="0,0,8,0"/>
              <Button x:Name="PrimaryBtn" Style="{StaticResource BtnPrimary}">
                <TextBlock x:Name="PrimaryText" Text="Install"/>
              </Button>
            </StackPanel>
            <StackPanel DockPanel.Dock="Left" Orientation="Horizontal">
              <Button x:Name="TestBtn" Style="{StaticResource Btn}" Padding="12,0" Margin="0,0,8,0" ToolTip="Send one sample question through the service">
                <TextBlock x:Name="TestText" Text="Test AI"/>
              </Button>
              <Button x:Name="OpenBtn" Style="{StaticResource Btn}" Padding="12,0" Margin="0,0,8,0" ToolTip="Open Countersign in your browser">
                <StackPanel Orientation="Horizontal">
                  <Viewbox Width="15" Height="15" Margin="0,0,7,0"><Canvas Width="24" Height="24"><Path Style="{StaticResource Ic}" Data="M15,3 H21 V9 M10,14 L21,3 M18,13 V19 A2,2 0 0 1 16,21 H5 A2,2 0 0 1 3,19 V8 A2,2 0 0 1 5,6 H11"/></Canvas></Viewbox>
                  <TextBlock Text="Open"/>
                </StackPanel>
              </Button>
              <Button x:Name="CopyBtn" Style="{StaticResource Btn}" Padding="12,0" ToolTip="Copy the team token for your colleagues">
                <StackPanel Orientation="Horizontal">
                  <Viewbox Width="15" Height="15" Margin="0,0,7,0"><Canvas Width="24" Height="24"><Path Style="{StaticResource Ic}" Data="M10,8 H20 A2,2 0 0 1 22,10 V20 A2,2 0 0 1 20,22 H10 A2,2 0 0 1 8,20 V10 A2,2 0 0 1 10,8 Z M4,16 C2.9,16 2,15.1 2,14 V4 C2,2.9 2.9,2 4,2 H14 C15.1,2 16,2.9 16,4"/></Canvas></Viewbox>
                  <TextBlock Text="Copy token"/>
                </StackPanel>
              </Button>
            </StackPanel>
          </DockPanel>
        </Border>
      </Grid>
    </Border>
  </Grid>
</Window>
'@

function Get-SetupState {
  $settings = @{}
  try {
    if (Test-Path -LiteralPath $EnvFile) {
      foreach ($line in Get-Content -LiteralPath $EnvFile) {
        if ($line -match '^\s*([A-Za-z_][A-Za-z0-9_]*)\s*=(.*)$') { $settings[$Matches[1]] = $Matches[2].Trim() }
      }
    }
  } catch { }
  $service = Get-Service -Name $ServiceName -ErrorAction SilentlyContinue
  $port = 8790
  if ($settings['PORT'] -match '^\d{1,5}$' -and [int]$settings['PORT'] -in 1..65535) { $port = [int]$settings['PORT'] }
  [pscustomobject]@{
    Installed    = [bool]$service
    Running      = [bool]($service -and $service.Status -eq 'Running')
    Provider     = if ($Providers.Contains("$($settings['PROVIDER'])")) { $settings['PROVIDER'] } else { 'claude' }
    Model        = $settings['MODEL']
    Listen       = if ($settings['HOST']) { $settings['HOST'] } else { '127.0.0.1' }
    Port         = $port
    HasKey       = @{ claude = [bool]$settings['ANTHROPIC_API_KEY']; gemini = [bool]$settings['GEMINI_API_KEY'] }
    Token        = $settings['COUNTERSIGN_TOKEN']
    FirewallOpen = [bool](Get-NetFirewallRule -DisplayName "Countersign ($ServiceName) TCP *" -ErrorAction SilentlyContinue)
    HasNode      = [bool]((Get-Command node.exe -ErrorAction SilentlyContinue) -or (Test-Path (Join-Path $env:ProgramFiles 'nodejs\node.exe')))
    HasWinget    = [bool](Get-Command winget.exe -ErrorAction SilentlyContinue)
  }
}

function Get-SystemTheme {
  try {
    $light = Get-ItemPropertyValue -Path 'HKCU:\Software\Microsoft\Windows\CurrentVersion\Themes\Personalize' -Name AppsUseLightTheme
    if ($light -eq 0) { return 'dark' }
  } catch { }
  'light'
}

function Get-ServiceUrl($state) {
  $h = $state.Listen
  $h = if ($h -in @('0.0.0.0', '::', 'localhost')) { '127.0.0.1' } elseif ($h.Contains(':')) { "[$h]" } else { $h }
  "http://${h}:$($state.Port)"
}

function Set-Icon($path, [string]$name) { $path.Data = [Windows.Media.Geometry]::Parse($Icons[$name]) }

# the logo mark as XAML, read from docs\brand\countersign-mark-small.svg so there is one source of truth
function Get-MarkXaml {
  $fallback = '<Viewbox Width="22" Height="22" TextElement.Foreground="{StaticResource Accent}"><Canvas Width="24" Height="24">' +
    "<Path Style=`"{StaticResource Ic}`" Data=`"$($Icons.circleCheck)`"/></Canvas></Viewbox>"
  $file = Join-Path $BrandDir 'countersign-mark-small.svg'
  try {
    $svg = [xml](Get-Content -LiteralPath $file -Raw)
    $ns = New-Object Xml.XmlNamespaceManager($svg.NameTable)
    $ns.AddNamespace('s', 'http://www.w3.org/2000/svg')
    $strokes = foreach ($p in $svg.SelectNodes('//s:path', $ns)) {
      if ($p.d -notmatch '^[MCLZAHV0-9.,\s-]+$') { throw 'unexpected path data' }
      "<Path Fill=`"{StaticResource InkBrush}`" Data=`"$($p.d)`"/>"
    }
    $dots = foreach ($c in $svg.SelectNodes('//s:circle', $ns)) {
      $x = [double]$c.cx; $y = [double]$c.cy; $r = [double]$c.r
      "M$($x - $r),$y A$r,$r 0 1 0 $($x + $r),$y A$r,$r 0 1 0 $($x - $r),$y Z"
    }
    if (-not $strokes) { return $fallback }
    '<Viewbox Width="32" Height="27" VerticalAlignment="Center"><Canvas Width="104" Height="89">' +
      '<Canvas.RenderTransform><TranslateTransform X="-12" Y="-22"/></Canvas.RenderTransform>' + ($strokes -join '') +
      "<Path Fill=`"{StaticResource Ink}`" Opacity=`"0.55`" Data=`"$($dots -join ' ')`"/></Canvas></Viewbox>"
  } catch { $fallback }
}

function New-SetupWindow($State, [string]$Theme = (Get-SystemTheme)) {
  Add-Type -AssemblyName PresentationFramework, PresentationCore, WindowsBase, System.Xaml
  $palette = $Palettes[$Theme]
  $ink = $LogoInk[$Theme]
  $brushes = (@($palette.Keys | ForEach-Object { "    <SolidColorBrush x:Key=`"$_`" Color=`"$($palette[$_])`"/>" }) +
    "    <LinearGradientBrush x:Key=`"InkBrush`" MappingMode=`"Absolute`" StartPoint=`"50,88`" EndPoint=`"111,25`"><GradientStop Offset=`"0`" Color=`"$($ink[0])`"/><GradientStop Offset=`"0.4`" Color=`"$($ink[1])`"/><GradientStop Offset=`"1`" Color=`"$($ink[2])`"/></LinearGradientBrush>") -join "`n"
  $xaml = $SetupXaml.Replace('<!--BRUSHES-->', $brushes).Replace('<!--MARK-->', (Get-MarkXaml)).Replace('__SHADOW__', $(if ($Theme -eq 'dark') { '0.6' } else { '0.16' }))
  $window = [Windows.Markup.XamlReader]::Parse($xaml)
  $ui = @{ Window = $window }
  foreach ($name in 'TitleBar', 'StatusPill', 'StatusDot', 'StatusText', 'MinBtn', 'CloseX', 'ProvClaude', 'ProvGemini',
    'Model', 'ModelChips', 'KeyLabel', 'KeyBox', 'KeyPlain', 'KeyEye', 'KeyEyeSlash',
    'KeyHint', 'KeyHintIcon', 'AccessLocal', 'AccessTeam', 'TeamCaption', 'Port', 'Firewall', 'Banner', 'BannerIcon',
    'BannerTitle', 'BannerBody', 'DetailsBtn', 'LogPanel', 'Log', 'Progress', 'ProgressMove', 'TestBtn',
    'TestText', 'OpenBtn', 'CopyBtn', 'CloseBtn', 'PrimaryBtn', 'PrimaryText') {
    $ui[$name] = $window.FindName($name)
  }
  $script:Ui = $ui
  $script:State = $State
  $script:Busy = $false
  $script:Testing = $false
  Set-WindowIcon $window

  $ui.TitleBar.add_MouseLeftButtonDown({ try { $script:Ui.Window.DragMove() } catch { } })
  $ui.MinBtn.add_Click({ $script:Ui.Window.WindowState = 'Minimized' })
  $ui.CloseX.add_Click({ $script:Ui.Window.Close() })
  $ui.CloseBtn.add_Click({ $script:Ui.Window.Close() })
  $window.add_Closing({ param($s, $e) if ($script:Busy) { $e.Cancel = $true } })
  $window.add_KeyDown({ param($s, $e) if ($e.Key -eq 'Escape') { $script:Ui.Window.Close() } })
  $ui.ProvClaude.add_Checked({ Update-ProviderFields })
  $ui.ProvGemini.add_Checked({ Update-ProviderFields })
  $ui.Model.add_TextChanged({ Sync-ModelChips })
  $ui.KeyEye.add_Click({ Switch-KeyVisibility })
  $ui.AccessLocal.add_Checked({ $script:Ui.Firewall.IsEnabled = $false })
  $ui.AccessTeam.add_Checked({ $script:Ui.Firewall.IsEnabled = -not $script:Busy })
  $ui.Port.add_PreviewTextInput({ param($s, $e) if ($e.Text -notmatch '^\d+$') { $e.Handled = $true } })
  $ui.PrimaryBtn.add_Click({ Start-SetupInstall })
  $ui.TestBtn.add_Click({ Start-SetupTest })
  # through explorer, so the browser does not run as administrator
  $ui.OpenBtn.add_Click({ Start-Process explorer.exe (Get-ServiceUrl $script:State) })
  $ui.CopyBtn.add_Click({
    if ($script:State.Token) {
      [Windows.Clipboard]::SetText($script:State.Token)
      Show-Banner 'ok' 'Team token copied' 'Each colleague enters it once per session in Settings.'
    }
  })
  $ui.DetailsBtn.add_Click({ Show-Log ($script:Ui.LogPanel.Visibility -ne 'Visible') })
  $window
}

function Set-WindowIcon($window) {
  $ico = Join-Path $BrandDir 'countersign.ico'
  if (Test-Path -LiteralPath $ico) { $window.Icon = [Windows.Media.Imaging.BitmapFrame]::Create((New-Object Uri $ico)) }
}

function Get-SelectedProvider { if ($script:Ui.ProvGemini.IsChecked) { 'gemini' } else { 'claude' } }

function Update-ProviderFields {
  $ui = $script:Ui; $st = $script:State
  $id = Get-SelectedProvider
  $info = $Providers[$id]
  $ui.KeyLabel.Text = $info.KeyName
  $ui.ModelChips.Children.Clear()
  $first = $true
  foreach ($m in $info.Models) {
    $chip = New-Object Windows.Controls.RadioButton
    $chip.Style = $ui.Window.Resources['Chip']
    $chip.GroupName = 'model'
    $chip.Tag = $m
    $text = New-Object Windows.Controls.TextBlock
    $run = New-Object Windows.Documents.Run($m)
    $run.FontFamily = $ui.Window.Resources['Mono']
    $text.Inlines.Add($run)
    if ($first) {
      $note = New-Object Windows.Documents.Run('  default')
      $note.Foreground = $ui.Window.Resources['Subtle']
      $text.Inlines.Add($note)
    }
    $chip.Content = $text
    $chip.add_Checked({ if (-not $script:SyncingChips) { $script:Ui.Model.Text = [string]$this.Tag } })
    [void]$ui.ModelChips.Children.Add($chip)
    $first = $false
  }
  $ui.Model.Text = if ($id -eq $st.Provider -and $st.Model) { $st.Model } else { $info.Models[0] }
  Sync-ModelChips
  if ($st.HasKey[$id]) {
    Set-Icon $ui.KeyHintIcon 'shieldCheck'
    $ui.KeyHintIcon.Stroke = $ui.Window.Resources['Accent']
    $ui.KeyHint.Text = 'A key is saved and never shown. Leave this blank to keep it.'
  } else {
    Set-Icon $ui.KeyHintIcon 'info'
    $ui.KeyHintIcon.Stroke = $ui.Window.Resources['Subtle']
    $ui.KeyHint.Text = "No $($info.Name) key saved yet."
  }
}

function Sync-ModelChips {
  $script:SyncingChips = $true
  try {
    $model = $script:Ui.Model.Text.Trim()
    foreach ($chip in $script:Ui.ModelChips.Children) { $chip.IsChecked = ([string]$chip.Tag -eq $model) }
  } finally { $script:SyncingChips = $false }
}

function Get-KeyText {
  if ($script:Ui.KeyPlain.Visibility -eq 'Visible') { $script:Ui.KeyPlain.Text } else { $script:Ui.KeyBox.Password }
}

function Switch-KeyVisibility {
  $ui = $script:Ui
  if ($ui.KeyPlain.Visibility -eq 'Visible') {
    $ui.KeyBox.Password = $ui.KeyPlain.Text
    $ui.KeyPlain.Text = ''
    $ui.KeyPlain.Visibility = 'Collapsed'; $ui.KeyBox.Visibility = 'Visible'; $ui.KeyEyeSlash.Visibility = 'Collapsed'
    $ui.KeyEye.ToolTip = 'Show the key'
  } else {
    $ui.KeyPlain.Text = $ui.KeyBox.Password
    $ui.KeyBox.Clear()
    $ui.KeyBox.Visibility = 'Collapsed'; $ui.KeyPlain.Visibility = 'Visible'; $ui.KeyEyeSlash.Visibility = 'Visible'
    $ui.KeyEye.ToolTip = 'Hide the key'
  }
}

function Clear-Key {
  $script:Ui.KeyBox.Clear()
  $script:Ui.KeyPlain.Text = ''
}

function Update-SetupWindow {
  $ui = $script:Ui; $st = $script:State; $r = $ui.Window.Resources
  $dot = [char]0x00B7
  if ($st.Running) {
    $ui.StatusPill.Background = $r['AccentSoft']; $ui.StatusDot.Fill = $r['Accent']; $ui.StatusText.Foreground = $r['Accent']
    $ui.StatusText.Text = "Running $dot $((Get-ServiceUrl $st) -replace '^http://', '')"
  } elseif ($st.Installed) {
    $ui.StatusPill.Background = $r['WarnSoft']; $ui.StatusDot.Fill = $r['Warn']; $ui.StatusText.Foreground = $r['Warn']
    $ui.StatusText.Text = 'Stopped'
  } else {
    $ui.StatusPill.Background = $r['Surface2']; $ui.StatusDot.Fill = $r['Subtle']; $ui.StatusText.Foreground = $r['Muted']
    $ui.StatusText.Text = 'Not installed'
  }
  $ui.PrimaryText.Text = if ($st.Installed) { 'Update' } else { 'Install' }
  $ui.ProvClaude.IsChecked = $st.Provider -eq 'claude'
  $ui.ProvGemini.IsChecked = $st.Provider -eq 'gemini'
  Update-ProviderFields
  $local = $st.Listen -in $Loopback
  # a team install bound to one address keeps it
  $script:TeamListen = if ($local) { '0.0.0.0' } else { $st.Listen }
  $ui.TeamCaption.Text = if ($script:TeamListen -in @('0.0.0.0', '::')) { 'Other PCs, with a team token' } else { "On $($script:TeamListen), with a token" }
  $ui.AccessLocal.IsChecked = $local
  $ui.AccessTeam.IsChecked = -not $local
  $ui.Firewall.IsChecked = $st.FirewallOpen
  $ui.Firewall.IsEnabled = -not $local
  $ui.Port.Text = [string]$st.Port
  $ui.TestBtn.IsEnabled = $st.Running
  $ui.OpenBtn.IsEnabled = $st.Running
  $ui.CopyBtn.Visibility = if ($st.Token) { 'Visible' } else { 'Collapsed' }
  Clear-Key
  if (-not $st.HasNode) {
    if ($st.HasWinget) { Show-Banner 'info' 'Node.js will be installed first' 'Countersign runs on Node.js, which this PC does not have. Install adds it with winget.' }
    else { Show-Banner 'error' 'Node.js is needed' 'Install it from https://nodejs.org, then open this window again.' }
  }
}

function Show-Banner([string]$kind, [string]$title, [string]$body) {
  $ui = $script:Ui; $r = $ui.Window.Resources
  switch ($kind) {
    'ok'    { $bg = 'AccentSoft'; $fg = 'Accent'; $icon = 'circleCheck' }
    'error' { $bg = 'DangerSoft'; $fg = 'Danger'; $icon = 'alert' }
    default { $bg = 'Surface2'; $fg = 'Muted'; $icon = 'info' }
  }
  $ui.Banner.Background = $r[$bg]
  Set-Icon $ui.BannerIcon $icon
  $ui.BannerIcon.Stroke = $r[$fg]
  $ui.BannerTitle.Text = $title
  $ui.BannerBody.Text = $body
  $ui.BannerBody.Visibility = if ($body) { 'Visible' } else { 'Collapsed' }
  $ui.DetailsBtn.Visibility = if ($ui.Log.Text) { 'Visible' } else { 'Collapsed' }
  $ui.Banner.Visibility = 'Visible'
}

function Show-Log([bool]$show) {
  $ui = $script:Ui
  $ui.LogPanel.Visibility = if ($show) { 'Visible' } else { 'Collapsed' }
  $ui.DetailsBtn.Content = if ($show) { 'Hide details' } else { 'Details' }
  if ($show) { $ui.Log.ScrollToEnd() }
}

function Add-SetupLog([string]$text) {
  $box = $script:Ui.Log
  if ($box.Text) { $box.AppendText("`r`n") }
  $box.AppendText(($text -replace "`r?`n", "`r`n"))
  $box.ScrollToEnd()
}

function Set-Progress([bool]$on) {
  $ui = $script:Ui
  if ($on) {
    $ui.Progress.Visibility = 'Visible'
    $animation = New-Object Windows.Media.Animation.DoubleAnimation(-160, 640, (New-Object Windows.Duration([TimeSpan]::FromSeconds(1.2))))
    $animation.RepeatBehavior = [Windows.Media.Animation.RepeatBehavior]::Forever
    $animation.EasingFunction = New-Object Windows.Media.Animation.SineEase
    $ui.ProgressMove.BeginAnimation([Windows.Media.TranslateTransform]::XProperty, $animation)
  } else {
    $ui.ProgressMove.BeginAnimation([Windows.Media.TranslateTransform]::XProperty, $null)
    $ui.Progress.Visibility = 'Hidden'
  }
}

function Set-SetupBusy([bool]$busy) {
  $script:Busy = $busy
  $ui = $script:Ui
  foreach ($name in 'ProvClaude', 'ProvGemini', 'Model', 'ModelChips', 'KeyBox', 'KeyPlain', 'KeyEye', 'AccessLocal',
    'AccessTeam', 'Port', 'PrimaryBtn', 'CopyBtn', 'CloseBtn', 'CloseX') {
    $ui[$name].IsEnabled = -not $busy
  }
  $ui.Firewall.IsEnabled = -not $busy -and $ui.AccessTeam.IsChecked
  $ui.TestBtn.IsEnabled = -not $busy -and -not $script:Testing -and $script:State.Running
  $ui.OpenBtn.IsEnabled = -not $busy -and $script:State.Running
  $ui.Window.Cursor = if ($busy) { [Windows.Input.Cursors]::AppStarting } else { $null }
  Set-Progress ($busy -or $script:Testing)
}

function Start-SetupInstall {
  $ui = $script:Ui
  $id = Get-SelectedProvider
  $model = $ui.Model.Text.Trim()
  $key = (Get-KeyText).Trim()
  $portText = $ui.Port.Text.Trim()
  if ($model -notmatch '^[A-Za-z0-9._:/-]*$') { Show-Banner 'error' 'Check the model name' 'It can only use letters, digits and . _ : / -'; return }
  if ($key -match '\s') { Show-Banner 'error' 'Check the API key' 'It must not contain spaces or line breaks.'; return }
  if ($portText -notmatch '^\d{1,5}$' -or [int]$portText -notin 1..65535) { Show-Banner 'error' 'Check the port' 'Use a number from 1 to 65535.'; return }
  $params = @{
    Provider = $id
    Port     = [int]$portText
    Listen   = if ($ui.AccessTeam.IsChecked) { $script:TeamListen } else { '127.0.0.1' }
  }
  if ($model) { $params.Model = $model }
  if (-not $script:State.HasNode) { $params.InstallNode = $true }
  if ($ui.AccessTeam.IsChecked -and $ui.Firewall.IsChecked) { $params.OpenFirewall = $true }
  if ($key) { $params.ApiKey = ConvertTo-SecureString $key -AsPlainText -Force } else { $params.SkipApiKey = $true }
  $key = $null
  $ui.Log.Clear()
  Show-Log $false
  Show-Banner 'info' "$(if ($script:State.Installed) { 'Updating' } else { 'Installing' }) Countersign..." $(if ($script:State.HasNode) { 'This takes a few seconds.' } else { 'Node.js is installed first, which can take a few minutes.' })
  $ui.DetailsBtn.Visibility = 'Visible'
  $ui.PrimaryText.Text = if ($script:State.Installed) { 'Updating...' } else { 'Installing...' }
  Set-SetupBusy $true

  $sync = [hashtable]::Synchronized(@{ Lines = New-Object 'Collections.Concurrent.ConcurrentQueue[string]'; Done = $false; ExitCode = 0; Error = $null })
  $runspace = [runspacefactory]::CreateRunspace()
  $runspace.Open()
  $runspace.SessionStateProxy.SetVariable('sync', $sync)
  $runspace.SessionStateProxy.SetVariable('installer', $InstallScript)
  $runspace.SessionStateProxy.SetVariable('params', $params)
  $shell = [powershell]::Create()
  $shell.Runspace = $runspace
  [void]$shell.AddScript({
    try {
      $global:LASTEXITCODE = 0
      & $installer @params *>&1 | ForEach-Object { $sync.Lines.Enqueue("$_") }
      $sync.ExitCode = $LASTEXITCODE
    } catch {
      $sync.Error = $_.Exception.Message
      $sync.ExitCode = 1
    } finally {
      $params.Clear()
      $sync.Done = $true
    }
  }.ToString())
  $script:Install = @{ Sync = $sync; Shell = $shell; Runspace = $runspace; Handle = $shell.BeginInvoke() }
  $timer = New-Object Windows.Threading.DispatcherTimer
  $timer.Interval = [TimeSpan]::FromMilliseconds(120)
  $timer.add_Tick({ Update-InstallProgress })
  $script:Install.Timer = $timer
  $timer.Start()
}

function Update-InstallProgress {
  $job = $script:Install
  if (-not $job) { return }
  $line = $null
  while ($job.Sync.Lines.TryDequeue([ref]$line)) { Add-SetupLog $line }
  if (-not $job.Sync.Done) { return }
  $job.Timer.Stop()
  try { $job.Shell.EndInvoke($job.Handle) } catch { }
  $job.Shell.Dispose(); $job.Runspace.Dispose()
  $script:Install = $null
  if ($job.Sync.Error) { Add-SetupLog "ERROR: $($job.Sync.Error)" }
  $ok = -not $job.Sync.Error -and $job.Sync.ExitCode -eq 0
  if ($ok) {
    $script:State = Get-SetupState
    Update-SetupWindow
    Set-SetupBusy $false
    $name = $Providers[$script:State.Provider].Name
    $model = if ($script:State.Model) { $script:State.Model } else { $Providers[$script:State.Provider].Models[0] }
    Show-Banner 'ok' 'Countersign is running' "$(Get-ServiceUrl $script:State) with $name ($model). Press Test AI to check the key."
  } else {
    Set-SetupBusy $false
    $ui = $script:Ui
    $ui.PrimaryText.Text = if ($script:State.Installed) { 'Update' } else { 'Install' }
    $reason = ($ui.Log.Text -split "`r`n" | Where-Object { $_ -like 'ERROR:*' } | Select-Object -Last 1)
    $body = if ($reason) { ($reason -replace '^ERROR:\s*', '') + ' Your choices are still in the form.' } else { 'Your choices are still in the form.' }
    Show-Banner 'error' 'Setup stopped' $body
    Show-Log $true
  }
}

function Start-SetupTest {
  Add-Type -AssemblyName System.Net.Http
  $ui = $script:Ui; $st = $script:State
  $client = New-Object Net.Http.HttpClient
  $client.Timeout = [TimeSpan]::FromSeconds(150)
  $request = New-Object Net.Http.HttpRequestMessage([Net.Http.HttpMethod]::Post, "$(Get-ServiceUrl $st)/answer")
  $request.Content = New-Object Net.Http.StringContent('{"question":"Do you encrypt customer data at rest?","max_words":25}', [Text.Encoding]::UTF8, 'application/json')
  if ($st.Token) { [void]$request.Headers.TryAddWithoutValidation('X-Team-Token', $st.Token) }
  $script:Testing = $true
  $script:Test = @{ Client = $client; Started = Get-Date; Task = $client.SendAsync($request) }
  $ui.TestBtn.IsEnabled = $false
  $ui.TestText.Text = 'Testing...'
  Set-Progress $true
  Show-Banner 'info' "Asking $($Providers[$st.Provider].Name) one sample question..." 'A first answer can take up to a minute.'
  $timer = New-Object Windows.Threading.DispatcherTimer
  $timer.Interval = [TimeSpan]::FromMilliseconds(250)
  $timer.add_Tick({ Complete-SetupTest })
  $script:Test.Timer = $timer
  $timer.Start()
}

function Complete-SetupTest {
  $test = $script:Test
  if (-not $test -or -not $test.Task.IsCompleted) { return }
  $test.Timer.Stop()
  $script:Test = $null
  $seconds = [int]((Get-Date) - $test.Started).TotalSeconds
  try {
    if ($test.Task.IsCanceled) { throw "No answer within $seconds s." }
    if ($test.Task.IsFaulted) { throw $test.Task.Exception.GetBaseException().Message }
    $response = $test.Task.Result
    $data = $response.Content.ReadAsStringAsync().Result | ConvertFrom-Json
    if ($response.IsSuccessStatusCode -and $data.answer) {
      $answer = [string]$data.answer
      if ($answer.Length -gt 260) { $answer = $answer.Substring(0, 257).TrimEnd() + '...' }
      Add-SetupLog "Test passed in $seconds s ($($data.model)):`r`n$($data.answer)"
      Show-Banner 'ok' "Test passed in $seconds s ($($data.model))" $answer
    } else {
      Add-SetupLog "Test failed after $seconds s (HTTP $([int]$response.StatusCode)): $($data.error.message)"
      Show-Banner 'error' "Test failed after $seconds s" "$($data.error.message)"
    }
  } catch {
    Add-SetupLog "Test failed: $($_.Exception.Message)"
    Show-Banner 'error' 'Test failed' $_.Exception.Message
  } finally {
    $test.Client.Dispose()
    $script:Testing = $false
    $script:Ui.TestText.Text = 'Test AI'
    $script:Ui.TestBtn.IsEnabled = $script:State.Running -and -not $script:Busy
    Set-Progress $script:Busy
  }
}

# dot-sourced (by a test, say): define the functions only
if ($MyInvocation.InvocationName -eq '.') { return }

try {
  $principal = New-Object Security.Principal.WindowsPrincipal([Security.Principal.WindowsIdentity]::GetCurrent())
  if (-not $principal.IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)) {
    try {
      Start-Process powershell.exe -Verb RunAs -WindowStyle Hidden -ArgumentList @('-NoProfile', '-ExecutionPolicy', 'Bypass', '-WindowStyle', 'Hidden', '-File', "`"$PSCommandPath`"")
    } catch {
      # 1223: the administrator prompt was declined
      $inner = $_.Exception.InnerException
      if (-not ($inner -is [ComponentModel.Win32Exception] -and $inner.NativeErrorCode -eq 1223)) { throw }
    }
    return
  }
  Add-Type -Namespace CountersignSetup -Name Native -MemberDefinition '[DllImport("user32.dll")] public static extern bool SetProcessDPIAware();'
  [void][CountersignSetup.Native]::SetProcessDPIAware()
  $window = New-SetupWindow (Get-SetupState)
  Update-SetupWindow
  [void]$window.ShowDialog()
} catch {
  Add-Type -AssemblyName PresentationFramework
  [void][Windows.MessageBox]::Show("Countersign setup could not start:`n`n$($_.Exception.Message)", 'Countersign Setup', 'OK', 'Error')
}
